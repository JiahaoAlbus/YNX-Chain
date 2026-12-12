import assert from "node:assert/strict";
import { test } from "node:test";
import { WalletConnectTransport, WALLETCONNECT_CHAIN, WALLETCONNECT_METHODS, WALLETCONNECT_EVENTS } from "../src/walletconnect-transport.mjs";

// Public synthetic addresses only; these tests never initialize a key or contact a relay.
const ACCOUNT_A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ACCOUNT_B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const ORIGIN = "https://dapp.example";
const NOW = 2_000_000_000_000;

function session(topic, account = ACCOUNT_A) {
  return {
    topic, expiry: NOW / 1000 + 3600,
    peer: { metadata: { name: "Synthetic DApp", url: ORIGIN } },
    namespaces: { eip155: { accounts: [`${WALLETCONNECT_CHAIN}:${account}`], methods: [...WALLETCONNECT_METHODS], events: [...WALLETCONNECT_EVENTS] } }
  };
}
function request(topic, method, account, id = 1) {
  const params = method === "personal_sign" ? ["0x01", account]
    : method === "eth_signTypedData_v4" ? [account, '{"domain":{"chainId":6423},"types":{},"primaryType":"Message","message":{}}']
      : [{ from: account, to: ACCOUNT_A, value: "0x0" }];
  return { topic, id, params: { chainId: WALLETCONNECT_CHAIN, request: { method, params } } };
}
function storage() {
  const records = new Map();
  return { records, async getItem(key) { return structuredClone(records.get(key)); }, async setItem(key, value) { records.set(key, structuredClone(value)); } };
}
async function fixture({ sessions = [session("topic-a"), session("topic-b", ACCOUNT_B)], store = storage(), disconnect = async () => {}, handlers: callbacks = {} } = {}) {
  const active = Object.fromEntries(sessions.map(value => [value.topic, value]));
  const handlers = new Map(), responses = [], events = [], approvals = [];
  const kit = {
    core: { storage: store, relayer: { connected: false }, pairing: {getPairings:()=>[],disconnect:async()=>{}} },
    pair:async()=>{}, rejectSession:async()=>{},getPendingSessionProposals:()=>[],
    on(name, callback) { handlers.set(name, callback); },
    getActiveSessions() { return active; },
    disconnectSession: disconnect,
    async respondSessionRequest(response) { responses.push(response); },
    async emitSessionEvent(event) { events.push(event); },
    async approveSession(input) { approvals.push(input); const approved = { ...session("approved-topic"), namespaces: input.namespaces }; active[approved.topic] = approved; return approved; }
  };
  const transport = new WalletConnectTransport({ projectId: "synthetic-project-id", metadata: { name: "Synthetic Wallet", url: "https://wallet.example" }, walletKitFactory: async () => kit, clock: () => NOW });
  await transport.start(callbacks);
  return { transport, kit, active, handlers, responses, events, approvals, store };
}
function code(expected) { return error => error?.code === expected; }
test('explicitly approved WalletConnect read methods use the selected session account',async()=>{
 const f=await fixture({sessions:[]});await f.transport.pair(pairURI);
 const methods=['eth_accounts','eth_chainId','net_version'];await f.handlers.get('session_proposal')(proposal(121,{eip155:{chains:[WALLETCONNECT_CHAIN],methods,events:[]}}));
 assert.deepEqual(f.transport.proposalPermissions(121).methods,methods);await f.transport.bindProposalAccount(121,ACCOUNT_A);await f.transport.approveSession(121,ACCOUNT_A);
 for(const method of methods){const e={topic:'approved-topic',id:21,params:{chainId:WALLETCONNECT_CHAIN,request:{method,params:[]}}};assert.equal(f.transport.authorizeRequest(e,ACCOUNT_A).method,method);assert.throws(()=>f.transport.authorizeRequest(e,ACCOUNT_B));assert.throws(()=>f.transport.authorizeRequest({...e,params:{...e.params,request:{method,params:['unexpected']}}},ACCOUNT_A));}
});

test("all signing methods require the requested account in this topic and selected in the Wallet", async () => {
  const { transport } = await fixture();
  for (const method of ["eth_sendTransaction", "personal_sign", "eth_signTypedData_v4"]) {
    assert.throws(() => transport.authorizeRequest(request("topic-a", method, ACCOUNT_B), ACCOUNT_B), code("UNAUTHORIZED_WALLETCONNECT_ACCOUNT"));
    assert.throws(() => transport.authorizeRequest(request("topic-a", method, ACCOUNT_A), ACCOUNT_B), code("UNAUTHORIZED_WALLETCONNECT_ACCOUNT"));
    assert.equal(transport.authorizeRequest(request("topic-b", method, ACCOUNT_B), ACCOUNT_B).topic, "topic-b");
    assert.throws(() => transport.authorizeRequest(request("topic-a", method, ACCOUNT_A)), code("INVALID_WALLETCONNECT_ACCOUNT"));
  }
});
test('contract methods require explicit namespace method, selected account and original live session',async()=>{
 const {transport,active}=await fixture();
 for(const method of ['ynx_preparePQContractAction','ynx_preparePQContractBroadcast','ynx_getPQContractOriginal']){
  const payload=method==='ynx_preparePQContractAction'?{version:1,account:ACCOUNT_A,action:{kind:'contract_execute',fee:'2',payload:{name:'SampleEVMWriteCounter'}}}:{version:1,account:ACCOUNT_A,operationId:'original_1',...(method==='ynx_getPQContractOriginal'?{refresh:false}:{})};
  const event={topic:'topic-a',id:1,params:{chainId:WALLETCONNECT_CHAIN,request:{method,params:[payload]}}};
  assert.equal(transport.authorizeRequest(event,ACCOUNT_A).method,method);
  assert.throws(()=>transport.authorizeRequest(event,ACCOUNT_B),code('UNAUTHORIZED_WALLETCONNECT_ACCOUNT'));
  active['topic-a'].namespaces.eip155.methods=active['topic-a'].namespaces.eip155.methods.filter(x=>x!==method);
  assert.throws(()=>transport.authorizeRequest(event,ACCOUNT_A),code('UNAUTHORIZED_WALLETCONNECT_METHOD'));
 }
});
test('remote errors retain only the bounded machine code, never arbitrary original diagnostic data',async()=>{
 const {transport,responses}=await fixture();
 await transport.respond('topic-a',1,{status:'error',code:4100,message:'Keep original',data:{code:'PQ_CONNECTION_ORIGINAL_RECONCILE_REQUIRED',wire:'DO_NOT_RETURN',cause:{private:true}}});
 assert.deepEqual(responses[0].response.error.data,{code:'PQ_CONNECTION_ORIGINAL_RECONCILE_REQUIRED'});
 await transport.respond('topic-a',2,{status:'error',code:4100,message:'Keep original',data:{code:'unsafe\ncode'}});
 assert.equal(Object.hasOwn(responses[1].response.error,'data'),false);
});

test("even a multi-account namespace cannot sign as an account other than the selected one", async () => {
  const value = session("multi-account-topic");
  value.namespaces.eip155.accounts.push(`${WALLETCONNECT_CHAIN}:${ACCOUNT_B}`);
  const { transport } = await fixture({ sessions: [value] });
  assert.throws(() => transport.authorizeRequest(request(value.topic, "personal_sign", ACCOUNT_A), ACCOUNT_B), code("UNAUTHORIZED_WALLETCONNECT_ACCOUNT"));
  assert.equal(transport.authorizeRequest(request(value.topic, "personal_sign", ACCOUNT_B), ACCOUNT_B).topic, value.topic);
});

test("EVM account comparison accepts case variants without accepting a different address", async () => {
  const mixed = `0x${"Aa".repeat(20)}`;
  const { transport } = await fixture({ sessions: [session("mixed-account-topic", mixed)] });
  assert.equal(transport.authorizeRequest(request("mixed-account-topic", "personal_sign", ACCOUNT_A), mixed).topic, "mixed-account-topic");
});

test("malformed or omitted signing accounts fail before a request can reach approval UI", async () => {
  const { transport } = await fixture();
  for (const [method, params] of [["personal_sign", ["0x01"]], ["personal_sign", ["0x01", "0x1234"]], ["eth_signTypedData_v4", [ACCOUNT_A]], ["eth_sendTransaction", [{}]], ["eth_sendTransaction", [[ACCOUNT_A]]]]) {
    const event = { topic: "topic-a", id: 1, params: { chainId: WALLETCONNECT_CHAIN, request: { method, params } } };
    assert.throws(() => transport.authorizeRequest(event, ACCOUNT_A), error => ["INVALID_WALLETCONNECT_ACCOUNT", "INVALID_WALLETCONNECT_REQUEST"].includes(error.code));
  }
});

test("disconnect tombstones a topic immediately and keeps it revoked when the remote call fails", async () => {
  const remote = Promise.withResolvers(), requested = Promise.withResolvers();
  const { transport } = await fixture({ disconnect: async () => { requested.resolve(); return remote.promise; } });
  const disconnecting = transport.disconnectSession("topic-a");
  const failed = assert.rejects(disconnecting, /synthetic relay failure/);
  assert.throws(() => transport.authorizeRequest(request("topic-a", "personal_sign", ACCOUNT_A), ACCOUNT_A), code("WALLETCONNECT_SESSION_DISCONNECTED"));
  assert.deepEqual(transport.sessions().map(value => value.topic), ["topic-b"]);
  assert.equal(transport.status().activeSessionCount, 1);
  await requested.promise;
  remote.reject(new Error("synthetic relay failure"));
  await failed;
  assert.throws(() => transport.authorizeRequest(request("topic-a", "personal_sign", ACCOUNT_B), ACCOUNT_B), code("WALLETCONNECT_SESSION_DISCONNECTED"));
  assert.equal(transport.authorizeRequest(request("topic-b", "personal_sign", ACCOUNT_B), ACCOUNT_B).origin, ORIGIN);
});

test("locally disconnected topics stay revoked across restart even when WalletKit retains the remote session", async () => {
  const store = storage();
  const first = await fixture({ store, disconnect: async () => { throw new Error("synthetic relay failure"); } });
  await assert.rejects(first.transport.disconnectSession("topic-a"), /synthetic relay failure/);
  const restored = [];
  const second = await fixture({ store, handlers: { onSessionRestore: value => restored.push(value.topic) } });
  assert.deepEqual(restored, ["topic-b"]);
  assert.equal(second.transport.status().activeSessionCount, 1);
  assert.throws(() => second.transport.authorizeRequest(request("topic-a", "personal_sign", ACCOUNT_A), ACCOUNT_A), code("WALLETCONNECT_SESSION_DISCONNECTED"));
  assert.equal(second.transport.authorizeRequest(request("topic-b", "personal_sign", ACCOUNT_B), ACCOUNT_B).topic, "topic-b");
});

test("session_delete revokes before an asynchronous local cleanup handler finishes", async () => {
  const cleanup = Promise.withResolvers();
  const { transport, handlers } = await fixture({ handlers: { onSessionDelete: () => cleanup.promise } });
  const deleting = handlers.get("session_delete")({ topic: "topic-a" });
  assert.throws(() => transport.authorizeRequest(request("topic-a", "personal_sign", ACCOUNT_A), ACCOUNT_A), code("WALLETCONNECT_SESSION_DISCONNECTED"));
  cleanup.resolve(); await deleting;
});

test("revoked topics cannot send successful results or account events, but may send rejection errors", async () => {
  const { transport, responses } = await fixture();
  await assert.rejects(transport.emitAccountAndChainChanged("topic-a", ACCOUNT_B), code("UNAUTHORIZED_WALLETCONNECT_ACCOUNT"));
  await transport.disconnectSession("topic-a");
  await assert.rejects(transport.respond("topic-a", 1, { status: "success", result: "synthetic-result" }), code("WALLETCONNECT_SESSION_DISCONNECTED"));
  await assert.rejects(transport.emitAccountAndChainChanged("topic-a", ACCOUNT_A), code("WALLETCONNECT_SESSION_DISCONNECTED"));
  assert.deepEqual(responses, []);
  await transport.respond("topic-a", 1, { status: "error", code: 4100, message: "Disconnected" });
  assert.equal(responses[0].response.error.code, 4100);
});

test("failed persistence still revokes locally and malformed saved revocations fail closed on startup", async () => {
  const broken = { async getItem() { return undefined; }, async setItem() { throw new Error("synthetic storage failure"); } };
  const { transport } = await fixture({ store: broken });
  await assert.rejects(transport.disconnectSession("topic-a"), code("WALLETCONNECT_SESSION_STORAGE_UNAVAILABLE"));
  assert.throws(() => transport.authorizeRequest(request("topic-a", "personal_sign", ACCOUNT_A), ACCOUNT_A), code("WALLETCONNECT_SESSION_DISCONNECTED"));
  await assert.rejects(fixture({ store: { async getItem() { return { version: 1, topics: [null] }; }, async setItem() {} } }), code("INVALID_WALLETCONNECT_SESSION_STORAGE"));
});

function proposal(id, requiredNamespaces, optionalNamespaces = {}) {
  return {id,params:{id,pairingTopic:"c".repeat(64),expiryTimestamp:NOW/1000+600,proposer:{metadata:{name:"Synthetic DApp",url:ORIGIN}},requiredNamespaces,optionalNamespaces}};
}
const pairURI = `wc:${"c".repeat(64)}@2?relay-protocol=irn&symKey=${"d".repeat(64)}&expiryTimestamp=${NOW/1000+300}`;

test("optional-only EIP155 proposals show and grant only supported Testnet permissions", async () => {
  const visible = [];
  const { transport, handlers, approvals } = await fixture({ sessions: [], handlers: { onSessionProposal: value => visible.push(value.id) } });
  await transport.pair(pairURI);
  await handlers.get("session_proposal")(proposal(101, {}, { eip155: { chains: ["eip155:1", WALLETCONNECT_CHAIN], methods: ["personal_sign", "eth_sign", "eth_sendTransaction"], events: ["accountsChanged", "unsupported-event"] }, solana: { chains: ["solana:mainnet"], methods: ["solana_signMessage"], events: [] } }));
  assert.deepEqual(visible, [101]);
  const review = transport.proposalPermissions(101);
  assert.deepEqual(review, { chains: [WALLETCONNECT_CHAIN], methods: ["personal_sign", "eth_sendTransaction"], events: ["accountsChanged"] });
  await transport.bindProposalAccount(101, ACCOUNT_A);
  await transport.approveSession(101, ACCOUNT_A);
  assert.deepEqual(approvals[0].namespaces.eip155, { ...review, accounts: [`${WALLETCONNECT_CHAIN}:${ACCOUNT_A}`] });
});

test("chain-qualified optional namespace is supported without widening required permissions", async () => {
  const { transport, handlers } = await fixture({ sessions: [] });
  await transport.pair(pairURI);
  await handlers.get("session_proposal")(proposal(102, {}, { [WALLETCONNECT_CHAIN]: { methods: ["personal_sign"], events: [] } }));
  assert.deepEqual(transport.proposalPermissions(102), { chains: [WALLETCONNECT_CHAIN], methods: ["personal_sign"], events: [] });
});

test("unsupported required namespaces and proposals without Testnet never reach approval UI", async () => {
  const visible = [], invalid = [];
  const { handlers } = await fixture({ sessions: [], handlers: { onSessionProposal: value => visible.push(value.id), onProposalInvalid: value => invalid.push(value.code) } });
  for (const value of [
    proposal(201, { eip155: { chains: [WALLETCONNECT_CHAIN], methods: ["eth_sign"], events: [] } }),
    proposal(202, { solana: { chains: ["solana:mainnet"], methods: [], events: [] } }, { eip155: { chains: [WALLETCONNECT_CHAIN], methods: ["personal_sign"], events: [] } }),
    proposal(203, {}, { eip155: { chains: ["eip155:1"], methods: ["personal_sign"], events: [] } }),
    proposal(204, { eip155: { chains: [], methods: [], events: [] } }),
  ]) await handlers.get("session_proposal")(value);
  assert.deepEqual(visible, []);
  assert.deepEqual(invalid, Array(4).fill("UNSUPPORTED_WALLETCONNECT_NAMESPACE"));
});
test('first-party address-only proposal retains empty methods and cannot authorize any remote RPC',async()=>{
 const visible=[],f=await fixture({sessions:[],handlers:{onSessionProposal:value=>visible.push(value.id)}});
 await f.transport.pair(pairURI);
 const input=proposal(301,{eip155:{chains:[WALLETCONNECT_CHAIN],methods:[],events:[...WALLETCONNECT_EVENTS]}});
 input.params.proposer.metadata.url='https://wallet.ynxweb4.com';await f.handlers.get('session_proposal')(input);
 assert.deepEqual(visible,[301]);assert.deepEqual(f.transport.proposalPermissions(301).methods,[]);
 await f.transport.bindProposalAccount(301,ACCOUNT_A);await f.transport.approveSession(301,ACCOUNT_A);
 assert.deepEqual(f.approvals[0].namespaces.eip155,{chains:[WALLETCONNECT_CHAIN],accounts:[`${WALLETCONNECT_CHAIN}:${ACCOUNT_A}`],methods:[],events:[...WALLETCONNECT_EVENTS]});
 for(const method of ['personal_sign','eth_signTypedData_v4','eth_sendTransaction','ynx_requestProductSessionV2','ynx_requestCentralBrowserSignIn','eth_accounts']){
  assert.throws(()=>f.transport.authorizeRequest({topic:'approved-topic',id:100,params:{chainId:WALLETCONNECT_CHAIN,request:{method,params:[]}}},ACCOUNT_A),code('UNAUTHORIZED_WALLETCONNECT_METHOD'));
 }
 assert.deepEqual(f.responses,[]);
});
test('PUBLIC pairing lost write ACK does not automatically overwrite its original quarantine',async()=>{
 const f=await fixture({sessions:[]}),originalSet=f.store.setItem.bind(f.store),writes=[],failure=Error('PUBLIC pairing ACK lost');let failed=false,sdk=0;f.kit.pair=async()=>{sdk++};
 f.store.setItem=async(key,value)=>{if(key==='ynx-wallet:walletconnect-pairing-quarantine:v1'){writes.push(structuredClone(value));if(!failed){failed=true;await originalSet(key,value);throw failure;}}return originalSet(key,value)};
 await assert.rejects(f.transport.pair(pairURI),error=>error===failure);await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));assert.equal(writes.length,1);assert.equal(sdk,0);assert.deepEqual(f.store.records.get('ynx-wallet:walletconnect-pairing-quarantine:v1'),writes[0]);assert.equal(f.transport.status().pair.cleanup,'unconfirmed');
});
test('PUBLIC duplicate proposal after lost write ACK cannot reopen its original review',async()=>{
 const visible=[],f=await fixture({sessions:[],handlers:{onSessionProposal:value=>visible.push(value.id)}});await f.transport.pair(pairURI);const originalSet=f.store.setItem.bind(f.store),writes=[],failure=Error('PUBLIC proposal ACK lost');let failed=false,rejected=0;f.kit.rejectSession=async()=>{rejected++};
 f.store.setItem=async(key,value)=>{if(key==='ynx-wallet:walletconnect-proposal-reviews:v1'){writes.push(structuredClone(value));if(!failed){failed=true;await originalSet(key,value);throw failure;}}return originalSet(key,value)};
 const raw=proposal(901,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);await f.handlers.get('session_proposal')(raw);await new Promise(r=>setImmediate(r));
 assert.deepEqual(visible,[]);assert.equal(writes.length,1);assert.deepEqual(f.store.records.get('ynx-wallet:walletconnect-proposal-reviews:v1'),writes[0]);assert.equal(f.approvals.length,0);assert.equal(rejected,0);
});
test('PUBLIC duplicate proposals wait for original durable capture and are displayed once',async()=>{
 const visible=[],f=await fixture({sessions:[],handlers:{onSessionProposal:value=>visible.push(value.id)}});await f.transport.pair(pairURI);const base=f.store.setItem.bind(f.store),entered=Promise.withResolvers(),release=Promise.withResolvers();let writes=0,rejections=0;f.kit.rejectSession=async()=>{rejections++};
 f.store.setItem=async(key,value)=>{if(key==='ynx-wallet:walletconnect-pairing-quarantine:v1'&&value.records.some(x=>x.review===true)){entered.resolve();await release.promise;}if(key==='ynx-wallet:walletconnect-proposal-reviews:v1')writes++;return base(key,value)};
 const raw=proposal(902,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}}),one=f.handlers.get('session_proposal')(raw);await entered.promise;const two=f.handlers.get('session_proposal')(raw);await new Promise(r=>setImmediate(r));assert.deepEqual(visible,[]);release.resolve();await Promise.all([one,two]);
 assert.deepEqual(visible,[902]);assert.equal(writes,1);assert.equal(rejections,0);
});
test('PUBLIC failed approval decision cannot be replaced by a later rejection',async()=>{
 const f=await fixture({sessions:[]});await f.transport.pair(pairURI);const raw=proposal(903,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);await f.transport.bindProposalAccount(903,ACCOUNT_A);
 const base=f.store.setItem.bind(f.store),failure=Error('PUBLIC decision ACK lost');let writes=0,rejects=0;f.kit.rejectSession=async()=>{rejects++};f.store.setItem=async(key,value)=>{if(key==='ynx-wallet:walletconnect-proposal-reviews:v1'&&value.records.some(x=>x.decision==='approve')){writes++;await base(key,value);throw failure}return base(key,value)};
 await assert.rejects(f.transport.approveSession(903,ACCOUNT_A),error=>error===failure);assert.equal(f.transport.proposalRecords.get('903').decision,'approve');await assert.rejects(f.transport.rejectSession(903));assert.equal(f.transport.proposalRecords.get('903').decision,'approve');assert.equal(writes,1);assert.equal(rejects,0);assert.equal(f.approvals.length,0);
});
test('PUBLIC reject ACK unknown preserves first failure and never rejects the original twice',async()=>{
 const f=await fixture({sessions:[]});await f.transport.pair(pairURI);const raw=proposal(907,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);let calls=0;const first=Error('PUBLIC rejection ACK unknown');f.kit.rejectSession=async()=>{calls++;throw first;};
 await assert.rejects(f.transport.rejectSession(907),e=>e===first);const before=structuredClone(f.store.records.get('ynx-wallet:walletconnect-proposal-reviews:v1'));
 await assert.rejects(f.transport.rejectSession(907),e=>e===first);assert.equal(calls,1);assert.deepEqual(f.store.records.get('ynx-wallet:walletconnect-proposal-reviews:v1'),before);assert.equal(f.transport.proposalRecords.get('907').decision,'reject');
});
test('PUBLIC approve ACK unknown cannot be overwritten by a rejection',async()=>{
 const f=await fixture({sessions:[]});await f.transport.pair(pairURI);const raw=proposal(908,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);await f.transport.bindProposalAccount(908,ACCOUNT_A);
 const first=Error('PUBLIC approval ACK unknown');let approvals=0,rejections=0;f.kit.approveSession=async()=>{approvals++;throw first;};f.kit.rejectSession=async()=>{rejections++;};
 await assert.rejects(f.transport.approveSession(908,ACCOUNT_A),e=>e===first);const before=structuredClone(f.store.records.get('ynx-wallet:walletconnect-proposal-reviews:v1'));
 await assert.rejects(f.transport.rejectSession(908),e=>e.code==='WALLETCONNECT_PROPOSAL_ALREADY_DECIDED');assert.equal(approvals,1);assert.equal(rejections,0);assert.deepEqual(f.store.records.get('ynx-wallet:walletconnect-proposal-reviews:v1'),before);assert.equal(f.transport.proposalRecords.get('908').decision,'approve');
});
test('PUBLIC concurrent rejection never sends twice and retains a falsy first cause',async()=>{
 const f=await fixture({sessions:[]});await f.transport.pair(pairURI);const raw=proposal(909,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);
 let entered,release,calls=0;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);f.kit.rejectSession=async()=>{calls++;entered();await gate;throw false;};
 const one=f.transport.rejectSession(909);await ready;await assert.rejects(f.transport.rejectSession(909),e=>e.code==='WALLETCONNECT_PROPOSAL_ACTION_IN_PROGRESS');release();await assert.rejects(one,e=>e===false);await assert.rejects(f.transport.rejectSession(909),e=>e===false);assert.equal(calls,1);
});
test('PUBLIC rejection refuses a different persisted original decision without overwriting it',async()=>{
 const f=await fixture({sessions:[]});await f.transport.pair(pairURI);const raw=proposal(910,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);
 const key='ynx-wallet:walletconnect-proposal-reviews:v1',changed=structuredClone(f.store.records.get(key));changed.records[0].state='decided';changed.records[0].decision='approve';f.store.records.set(key,changed);let rejects=0;f.kit.rejectSession=async()=>{rejects++;};
 await assert.rejects(f.transport.rejectSession(910),e=>e.code==='WALLETCONNECT_ORIGINAL_PROPOSAL_UNAVAILABLE');assert.equal(rejects,0);assert.deepEqual(f.store.records.get(key),changed);assert.equal(f.transport.proposalRecords.get('910').state,'undecided');
});
test('PUBLIC restart does not reopen a rejection whose SDK acknowledgement was lost',async()=>{
 const f=await fixture({sessions:[]});await f.transport.pair(pairURI);const raw=proposal(911,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);let sent=0;const first=Error('PUBLIC reject acknowledgement lost');f.kit.rejectSession=async()=>{sent++;throw first;};await assert.rejects(f.transport.rejectSession(911),e=>e===first);
 const visible=[],cold=await fixture({sessions:[],store:f.store,handlers:{onSessionProposal:p=>visible.push(p.id)}});let retried=0;cold.kit.rejectSession=async()=>{retried++;};await cold.handlers.get('session_proposal')(raw);assert.deepEqual(visible,[]);assert.equal(cold.transport.proposalRecords.get('911').decision,'reject');assert.equal(sent,1);assert.equal(retried,0);
});
test('PUBLIC rejection cannot enter SDK after the original changes during storage read',async()=>{
 const f=await fixture({sessions:[]});await f.transport.pair(pairURI);const raw=proposal(912,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);
 let enter,release,rejects=0;const started=new Promise(r=>enter=r),gate=new Promise(r=>release=r),base=f.store.getItem.bind(f.store);f.kit.rejectSession=async()=>{rejects++;};
 f.store.getItem=async key=>{const snapshot=await base(key);if(key==='ynx-wallet:walletconnect-proposal-reviews:v1'){enter();await gate;}return snapshot;};
 const work=f.transport.rejectSession(912);await started;f.transport.proposals.delete('912');release();await assert.rejects(work,e=>e.code==='WALLETCONNECT_ORIGINAL_PROPOSAL_UNAVAILABLE');assert.equal(rejects,0);assert.equal(f.transport.proposalRecords.get('912').state,'undecided');
});
test('PUBLIC capture write before effect preserves original request without automatic SDK decision',async()=>{
 const visible=[],invalid=[],f=await fixture({sessions:[],handlers:{onSessionProposal:v=>visible.push(v.id),onProposalInvalid:v=>invalid.push(v.code)}});await f.transport.pair(pairURI);const base=f.store.setItem.bind(f.store),failure=Error('PUBLIC storage unavailable before write');let writes=0,rejects=0;f.kit.rejectSession=async()=>{rejects++};
 f.store.setItem=async(k,v)=>{if(k==='ynx-wallet:walletconnect-proposal-reviews:v1'){writes++;throw failure}return base(k,v)};
 const raw=proposal(904,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);await f.handlers.get('session_proposal')(raw);const malformed=structuredClone(raw);malformed.params.proposer.metadata.url='http://unsafe.example';await f.handlers.get('session_proposal')(malformed);
 assert.equal(writes,1);assert.equal(rejects,0);assert.deepEqual(visible,[]);assert.equal(f.approvals.length,0);assert.equal(invalid[0],'WALLETCONNECT_PROPOSAL_CAPTURE_UNCONFIRMED');await assert.rejects(f.transport.proposalWrites,e=>e===failure);
});
test('PUBLIC invalid new input receives one SDK rejection without creating a review',async()=>{
 const f=await fixture({sessions:[]});let rejects=0;f.kit.rejectSession=async()=>{rejects++};const invalid=proposal(905,{solana:{chains:['solana:mainnet'],methods:[],events:[]}});await f.handlers.get('session_proposal')(invalid);await f.handlers.get('session_proposal')(invalid);assert.equal(rejects,1);assert.equal(f.transport.proposalRecords.has('905'),false);assert.equal(f.approvals.length,0);
});
test('PUBLIC restart retains persisted approval decision without another SDK decision',async()=>{
 const f=await fixture({sessions:[]});await f.transport.pair(pairURI);const raw=proposal(906,{}, {eip155:{chains:[WALLETCONNECT_CHAIN],methods:['personal_sign'],events:[]}});await f.handlers.get('session_proposal')(raw);await f.transport.bindProposalAccount(906,ACCOUNT_A);const base=f.store.setItem.bind(f.store),failure=Error('PUBLIC decision ACK lost');f.store.setItem=async(k,v)=>{if(k==='ynx-wallet:walletconnect-proposal-reviews:v1'&&v.records.some(x=>x.decision==='approve')){await base(k,v);throw failure}return base(k,v)};await assert.rejects(f.transport.approveSession(906,ACCOUNT_A),e=>e===failure);
 f.store.setItem=base;const visible=[],g=await fixture({sessions:[],store:f.store,handlers:{onSessionProposal:v=>visible.push(v.id)}});let rejects=0;g.kit.rejectSession=async()=>{rejects++};await g.handlers.get('session_proposal')(raw);assert.deepEqual(visible,[]);assert.equal(rejects,0);assert.equal(g.approvals.length,0);assert.equal(g.transport.proposalRecords.get('906').decision,'approve');
});
