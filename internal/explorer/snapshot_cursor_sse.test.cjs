// Run after npm ci --ignore-scripts --prefix internal/explorer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {parseHTML} = require('linkedom');

const source = fs.readFileSync(path.join(__dirname, 'web.go'), 'utf8');
const html = source.match(/const indexHTML = `([\s\S]*?)`\s*$/)[1];
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const tick = () => new Promise(resolve => setImmediate(resolve));
const ok = data => ({ok: true, json: async () => data});
const tx = hash => ({hash, from: 'alice', to: 'bob', type: 'transfer', amount: 1, fee: 0});
const summary = {network: {name: 'test', chainId: '1'}, wallet: {chainIdHex: '0x1'}, rpcHeight: 0, lastCheckedAt: '2026-01-01T00:00:00Z', ok: true};
const v2 = {cursorVersion: 2, snapshotHeight: '1', snapshotBlockHash: 'block-1'};

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return {promise, resolve};
}
async function page(initialPage, initialBlocks = [], expectOld = true, blockNextCursor = "") {
  const {window} = parseHTML(html);
  const {document} = window;
  const handlers = {};
  class FakeEventSource {
    addEventListener(name, handler) { handlers[name] = handler; }
  }
  Object.assign(window, {EventSource: FakeEventSource, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {}});
  Object.defineProperty(document.getElementById('txFilter'), 'value', {value: 'all', writable: true});
  const requests = [];
  let firstPage = initialPage;
  let nextPage;
  let nextBlockPage;
  let refreshGate;
  const fetch = async url => {
    requests.push(url);
    if (url.startsWith('/api/txs?limit=25')) return await nextPage;
    if (url.startsWith('/api/txs?limit=12')) return refreshGate ? await refreshGate.promise : ok(firstPage);
    if (url === '/api/summary') return ok(summary);
    if (url.startsWith('/api/blocks/latest?limit=25')) return await nextBlockPage;
    if (url.startsWith('/api/blocks/latest')) return ok({blocks: initialBlocks, nextCursor: blockNextCursor});
    if (url.startsWith('/api/validators')) return ok({});
    if (url.startsWith('/api/resource-market/analytics')) return ok({});
    if (url.startsWith('/api/accounts?')) return ok({accounts: []});
    throw new Error('unexpected fetch ' + url);
  };
  const context = {window, document, EventSource: FakeEventSource, fetch, location: {pathname: '/'}, history: {pushState() {}}, navigator: {}, localStorage: {getItem: () => 'en', setItem() {}}, requestAnimationFrame() {}, URL, Intl, Date, console};
  vm.createContext(context);
  vm.runInContext(script, context);
  await tick();
  assert.ok(handlers.dashboard, 'actual page installed dashboard handler');
  if (expectOld) assert.match(document.getElementById('txsBody').textContent, /OLD/);
  return {
    document, requests,
    stream(transactions, blocks = []) { handlers.dashboard({data: JSON.stringify({summary, blocks, transactions, validators: {}, resources: {}})}); },
    pauseRefresh() { refreshGate = deferred(); return refreshGate; },
    older(response) { nextPage = response; return document.getElementById('olderTransactions').onclick(); },
    olderBlock(response) { nextBlockPage = response; return document.getElementById('olderBlocks').onclick(); },
    refresh(page) { firstPage = page; document.getElementById('refreshButton').click(); },
  };
}

test('SSE invalidates old v2 page before later continuation; explicit refresh restores paging', async () => {
  const view = await page({...v2, transactions: [tx('OLD')], nextCursor: 'cursor-old'});
  view.stream([tx('NEW')]);
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent, /OLD/);
  assert.match(view.document.getElementById('txsBody').textContent, /NEW/);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
  assert.match(view.document.getElementById('toast').textContent, /start again/);
  await view.older(ok({...v2, transactions: [tx('OLDER')]}));
  assert.equal(view.requests.filter(url => url.startsWith('/api/txs?limit=25')).length, 0);
  view.refresh({...v2, snapshotHeight: '2', snapshotBlockHash: 'block-2', transactions: [tx('NEW')], nextCursor: 'cursor-new'});
  await tick();
  assert.equal(view.document.getElementById('olderTransactions').hidden, false);
  await view.older(ok({...v2, snapshotHeight: '2', snapshotBlockHash: 'block-2', transactions: [tx('OLDER2')], nextCursor: ''}));
  assert.match(view.document.getElementById('txsBody').textContent, /OLDER2/);
});

test('SSE while older v2 page is in flight discards late old page', async () => {
  const view = await page({...v2, transactions: [tx('OLD')], nextCursor: 'cursor-old'});
  const waiting = deferred();
  const pending = view.older(waiting.promise);
  view.stream([tx('NEW')]);
  waiting.resolve(ok({...v2, transactions: [tx('OLDER')], nextCursor: ''}));
  await pending;
  assert.match(view.document.getElementById('txsBody').textContent, /NEW/);
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent, /OLDER|OLD/);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
});

test('legacy v1 continues to merge live rows and its existing cursor', async () => {
  const view = await page({cursorVersion: 1, transactions: [tx('OLD')], nextCursor: 'legacy'});
  view.stream([tx('NEW')]);
  assert.equal(view.document.getElementById('olderTransactions').hidden, false);
  await view.older(ok({cursorVersion: 1, transactions: [tx('OLDER')], nextCursor: ''}));
  assert.match(view.document.getElementById('txsBody').textContent, /OLDER/);
});

test('SSE containing only known v2 transactions preserves normal continuation', async () => {
  const anchor = {height: 1, hash: 'block-1', transactions: [], time: '2026-01-01T00:00:00Z'};
  const view = await page({...v2, transactions: [tx('OLD')], nextCursor: 'cursor-old'}, [anchor]);
  view.stream([tx('OLD')], [anchor]);
  assert.equal(view.document.getElementById('olderTransactions').hidden, false);
  await view.older(ok({...v2, transactions: [tx('OLDER')], nextCursor: ''}));
  assert.match(view.document.getElementById('txsBody').textContent, /OLD/);
  assert.match(view.document.getElementById('txsBody').textContent, /OLDER/);
});


test('reorg invalidates an in-flight v2 page before replacement load completes', async () => {
  const oldBlock = {height: 1, hash: 'block-1', transactions: [], time: '2026-01-01T00:00:00Z'};
  const view = await page({...v2, transactions: [tx('OLD')], nextCursor: 'cursor-old'}, [oldBlock]);
  const waiting = deferred();
  const pending = view.older(waiting.promise);
  const refresh = view.pauseRefresh();
  view.stream([tx('NEW')], [{...oldBlock, hash: 'fork-1'}]);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
  waiting.resolve(ok({...v2, transactions: [tx('OLDER')], nextCursor: ''}));
  await pending;
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent, /OLDER/);
  refresh.resolve(ok({...v2, snapshotBlockHash: 'fork-1', transactions: [tx('NEW')], nextCursor: ''}));
  await tick();
  assert.match(view.document.getElementById('txsBody').textContent, /NEW/);
});

test('same hash re-included in a different block without anchor overlap ends old snapshot', async () => {
  const anchor = {height: 1, hash: 'block-1', transactions: [], time: '2026-01-01T00:00:00Z'};
  const original = {...tx('OLD'), blockNumber: 1, blockHash: 'block-1'};
  const view = await page({...v2, transactions: [original], nextCursor: 'cursor-old'}, [anchor]);
  view.stream([{...original, blockNumber: 30, blockHash: 'block-30'}], [{...anchor, height: 30, hash: 'block-30'}]);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
  assert.match(view.document.getElementById('toast').textContent, /start again/);
  await view.older(ok({...v2, transactions: [tx('OLDER')]}));
  assert.equal(view.requests.filter(url => url.startsWith('/api/txs?limit=25')).length, 0);
});

test('same hash with changed transaction content ends old snapshot even with anchor', async () => {
  const anchor = {height: 1, hash: 'block-1', transactions: [], time: '2026-01-01T00:00:00Z'};
  const original = {...tx('OLD'), blockNumber: 1, blockHash: 'block-1'};
  const view = await page({...v2, transactions: [original], nextCursor: 'cursor-old'}, [anchor]);
  view.stream([{...original, amount: 7}], [anchor]);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
  assert.match(view.document.getElementById('toast').textContent, /start again/);
});

test('unchanged rows without proof of old anchor end old snapshot', async () => {
  const anchor = {height: 1, hash: 'block-1', transactions: [], time: '2026-01-01T00:00:00Z'};
  const original = {...tx('OLD'), blockNumber: 1, blockHash: 'block-1'};
  const view = await page({...v2, transactions: [original], nextCursor: 'cursor-old'}, [anchor]);
  view.stream([original], []);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
  assert.match(view.document.getElementById('toast').textContent, /start again/);
});

test('v2 rows with unsafe numeric values cannot be treated as proven equal', async () => {
  const anchor = {height: 1, hash: 'block-1', transactions: [], time: '2026-01-01T00:00:00Z'};
  const original = {...tx('OLD'), nonce: 9007199254740992};
  const view = await page({...v2, transactions: [original], nextCursor: 'cursor-old'}, [anchor]);
  view.stream([original], [anchor]);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
});

test('same transaction object with different key ordering preserves the page', async () => {
  const anchor = {height: 1, hash: 'block-1', transactions: [], time: '2026-01-01T00:00:00Z'};
  const original = {hash: 'OLD', type: 'transfer', amount: 1, fee: 0};
  const view = await page({...v2, transactions: [original], nextCursor: 'cursor-old'}, [anchor]);
  view.stream([{fee: 0, amount: 1, type: 'transfer', hash: 'OLD'}], [anchor]);
  assert.equal(view.document.getElementById('olderTransactions').hidden, false);
});

test('same-hash re-inclusion rejects a late page from the old snapshot', async () => {
  const anchor = {height: 1, hash: 'block-1', transactions: [], time: '2026-01-01T00:00:00Z'};
  const original = {...tx('OLD'), blockNumber: 1, blockHash: 'block-1'};
  const view = await page({...v2, transactions: [original], nextCursor: 'cursor-old'}, [anchor]);
  const waiting = deferred();
  const pending = view.older(waiting.promise);
  view.stream([{...original, blockNumber: 30, blockHash: 'block-30'}], [{...anchor, height: 30, hash: 'block-30'}]);
  waiting.resolve(ok({...v2, transactions: [tx('OLDER')], nextCursor: ''}));
  await pending;
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent, /OLDER/);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
});

test('top transaction list rejects repeated prior-page transaction', async () => {
  const view = await page({...v2, transactions: [tx('OLD')], nextCursor: 'cursor-old'});
  await view.older(ok({...v2, transactions: [tx('OLD'),tx('NEWER')], nextCursor: ''}));
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent, /NEWER/);
  assert.match(view.document.getElementById('toast').textContent, /start again/);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
});

test('top transaction list rejects duplicates within the response page', async () => {
  const view = await page({...v2, transactions: [tx('OLD')], nextCursor: 'cursor-old'});
  await view.older(ok({...v2, transactions: [tx('DUP'),tx('DUP')], nextCursor: ''}));
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent, /DUP/);
  assert.match(view.document.getElementById('toast').textContent, /start again/);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
});

test('legacy v1 duplicate pages also preserve existing rows and require restart', async () => {
  const view = await page({cursorVersion: 1, transactions: [tx('OLD')], nextCursor: 'legacy'});
  await view.older(ok({cursorVersion: 1, transactions: [tx('OLD'),tx('NEWER')], nextCursor: ''}));
  assert.match(view.document.getElementById('txsBody').textContent, /OLD/);
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent, /NEWER/);
  assert.match(view.document.getElementById('toast').textContent, /start again/);
  assert.equal(view.document.getElementById('olderTransactions').hidden, true);
});

test('transaction list prefers exact amount and fee strings to rounded JSON numbers', async () => {
  const rounded = JSON.parse('9007199254740993');
  const view = await page({...v2, transactions: [{...tx('OLD'), amount: rounded, fee: rounded, amountExact: '9007199254740993', feeExact: '9007199254740993'}], nextCursor: ''});
  const text = view.document.getElementById('txsBody').textContent;
  assert.match(text, /9,007,199,254,740,993/);
  assert.doesNotMatch(text, /9,007,199,254,740,992/);
});

test('transaction list does not present unsafe old numeric amounts as exact', async () => {
  const rounded = JSON.parse('9007199254740993');
  const view = await page({...v2, transactions: [{...tx('OLD'), amount: rounded, fee: rounded}], nextCursor: ''});
  const text = view.document.getElementById('txsBody').textContent;
  assert.match(text, /unavailable/i);
  assert.doesNotMatch(text, /9,007,199,254,740,992/);
});

test('quick search does not match a rounded unsafe legacy amount', async () => {
  const rounded = JSON.parse('9007199254740993');
  const view = await page({...v2, transactions: [{...tx('OLD'), amount: rounded}], nextCursor: ''});
  const input = view.document.getElementById('txQuickFind');
  input.value = '9007199254740992';
  input.oninput();
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent, /OLD/);
});

test('malformed transaction continuation preserves rows and requires restart', async () => {
  for (const pageResponse of [
    {...v2, transactions: null, nextCursor: ''},
    {...v2, transactions: [tx('NEWER')], nextCursor: 'cursor-old'},
    {...v2, transactions: [], nextCursor: 'other'},
    {...v2, transactions: [tx('NEWER')], nextCursor: {bad: true}},
  ]) {
    const view = await page({...v2, transactions: [tx('OLD')], nextCursor: 'cursor-old'});
    await view.older(ok(pageResponse));
    assert.match(view.document.getElementById('txsBody').textContent, /OLD/);
    assert.doesNotMatch(view.document.getElementById('txsBody').textContent, /NEWER/);
    assert.equal(view.document.getElementById('olderTransactions').hidden, true);
    assert.match(view.document.getElementById('toast').textContent, /start again/);
  }
});

test('temporary transaction page failure leaves old rows and allows explicit retry', async () => {
  const view = await page({...v2, transactions: [tx('OLD')], nextCursor: 'cursor-old'});
  await view.older({ok:false,json:async()=>({code:'indexer_unavailable'})});
  assert.match(view.document.getElementById('txsBody').textContent, /OLD/);
  assert.equal(view.document.getElementById('olderTransactions').hidden, false);
  assert.equal(view.document.getElementById('olderTransactions').disabled, false);
  await view.older(ok({...v2, transactions: [tx('OLDER')], nextCursor: ''}));
  assert.match(view.document.getElementById('txsBody').textContent, /OLDER/);
});

const v4 = {cursorVersion:4,snapshotHeight:'1',snapshotBlockHash:'block-1',snapshotContentRoot:'a'.repeat(64)};
test('v4 matching triple allows continuation',async()=>{
  const view=await page({...v4,transactions:[tx('OLD')],nextCursor:'cursor-old'});
  await view.older(ok({...v4,transactions:[tx('OLDER')],nextCursor:''}));
  assert.match(view.document.getElementById('txsBody').textContent,/OLD/);assert.match(view.document.getElementById('txsBody').textContent,/OLDER/);
});

test('v4 changed height, hash, root or version never mixes continuation',async()=>{
  for(const change of [{snapshotHeight:'2'},{snapshotBlockHash:'block-2'},{snapshotContentRoot:'b'.repeat(64)},{snapshotContentRoot:undefined},{cursorVersion:3},{cursorVersion:99}]){
    const view=await page({...v4,transactions:[tx('OLD')],nextCursor:'cursor-old'});
    await view.older(ok({...v4,...change,transactions:[tx('MIXED')],nextCursor:''}));
    assert.match(view.document.getElementById('txsBody').textContent,/OLD/);assert.doesNotMatch(view.document.getElementById('txsBody').textContent,/MIXED/);
    assert.equal(view.document.getElementById('olderTransactions').hidden,true);assert.match(view.document.getElementById('toast').textContent,/start again/i);
  }
});

test('v4 without stream root keeps fixed rows and cursor until user refreshes',async()=>{
  const view=await page({...v4,transactions:[tx('OLD')],nextCursor:'cursor-old'});
  view.stream([tx('LIVE')]);
  assert.match(view.document.getElementById('txsBody').textContent,/OLD/);assert.doesNotMatch(view.document.getElementById('txsBody').textContent,/LIVE/);
  assert.equal(view.document.getElementById('olderTransactions').hidden,false);
  assert.equal(view.document.getElementById('v4SnapshotNotice').hidden,false);
  await view.older(ok({...v4,transactions:[tx('OLDER')],nextCursor:''}));
  assert.match(view.document.getElementById('txsBody').textContent,/OLDER/);
  view.refresh({...v4,snapshotHeight:'2',snapshotBlockHash:'block-2',snapshotContentRoot:'b'.repeat(64),transactions:[tx('LIVE')],nextCursor:''});
  await tick();assert.match(view.document.getElementById('txsBody').textContent,/LIVE/);assert.equal(view.document.getElementById('v4SnapshotNotice').hidden,true);
});

test('v4 temporary warming and capacity failures keep old rows and cursor for retry',async()=>{
 for(const code of ['snapshot_warming','snapshot_capacity_exhausted','snapshot_canceled']){
  const view=await page({...v4,transactions:[tx('OLD')],nextCursor:'cursor-old'});
  await view.older({ok:false,status:503,json:async()=>({code})});
  assert.match(view.document.getElementById('txsBody').textContent,/OLD/);assert.equal(view.document.getElementById('olderTransactions').hidden,false);
  await view.older(ok({...v4,transactions:[tx('OLDER')],nextCursor:''}));assert.match(view.document.getElementById('txsBody').textContent,/OLDER/);
 }
});

test('v4 expired cursor keeps already read data but refuses reuse',async()=>{
  const view=await page({...v4,transactions:[tx('OLD')],nextCursor:'old-cursor'});
  await view.older({ok:false,status:400,json:async()=>({code:'legacy_cursor_expired'})});
  assert.match(view.document.getElementById('txsBody').textContent,/OLD/);assert.equal(view.document.getElementById('olderTransactions').hidden,true);assert.match(view.document.getElementById('toast').textContent,/start again/i);
});


test('unknown and v3 initial versions cannot silently become legacy pages',async()=>{
 for(const version of [3,99]){
  const view=await page({cursorVersion:version,transactions:[tx('OLD')],nextCursor:'old'},[],false);
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent,/OLD/);
  assert.match(view.document.getElementById('statusText').textContent,/degraded/i);
 }
});

test('v4 malformed initial root or noncanonical height is rejected',async()=>{
 for(const change of [{snapshotContentRoot:undefined},{snapshotContentRoot:'A'.repeat(64)},{snapshotHeight:'01'},{snapshotBlockHash:''}]){
  const view=await page({...v4,...change,transactions:[tx('OLD')],nextCursor:'old'},[],false);
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent,/OLD/);
  assert.match(view.document.getElementById('statusText').textContent,/degraded/i);
 }
});

test('v4 empty retained index has no snapshot fields or cursor',async()=>{
 const view=await page({cursorVersion:4,transactions:[],nextCursor:''},[],false);
 assert.match(view.document.getElementById('statusText').textContent,/operational/i);
 assert.equal(view.document.getElementById('olderTransactions').hidden,true);
});

test('v4 reorg disables old cursor before slow replacement read',async()=>{
 const anchor={height:1,hash:'block-1',transactions:[],time:'2026-01-01T00:00:00Z'};
 const view=await page({...v4,transactions:[tx('OLD')],nextCursor:'old'},[anchor]);
 const waiting=deferred(),pending=view.older(waiting.promise),refresh=view.pauseRefresh();
 view.stream([tx('LIVE')],[{...anchor,hash:'fork-1'}]);
 assert.equal(view.document.getElementById('olderTransactions').hidden,true);
 assert.equal(view.document.getElementById('v4SnapshotNotice').hidden,false);
 waiting.resolve(ok({...v4,transactions:[tx('OLDER')],nextCursor:''}));await pending;
 assert.doesNotMatch(view.document.getElementById('txsBody').textContent,/OLDER/);
 refresh.resolve(ok({...v4,snapshotBlockHash:'fork-1',snapshotContentRoot:'b'.repeat(64),transactions:[tx('LIVE')],nextCursor:''}));await tick();
 assert.match(view.document.getElementById('txsBody').textContent,/LIVE/);
});

test('rootless live event during a v4 continuation cannot mix rows or lose the cursor',async()=>{
  const view=await page({...v4,transactions:[tx('OLD')],nextCursor:'cursor-old'});
  const waiting=deferred(),pending=view.older(waiting.promise);view.stream([tx('LIVE')]);
  waiting.resolve(ok({...v4,transactions:[tx('OLDER')],nextCursor:''}));await pending;
  const text=view.document.getElementById('txsBody').textContent;
  assert.match(text,/OLD/);assert.match(text,/OLDER/);assert.doesNotMatch(text,/LIVE/);
  assert.equal(view.document.getElementById('v4SnapshotNotice').hidden,false);
});

test('invalid v4 refresh leaves previously displayed rows in place',async()=>{
  const view=await page({...v2,transactions:[tx('OLD')],nextCursor:'old'});
  view.refresh({...v4,snapshotContentRoot:undefined,transactions:[tx('MIXED')],nextCursor:'new'});
  await tick();assert.match(view.document.getElementById('txsBody').textContent,/OLD/);
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent,/MIXED/);
  assert.match(view.document.getElementById('statusText').textContent,/degraded/i);
});

test('v4 bounded scan keeps cursor on empty segments and retries manually', async () => {
  const v4={cursorVersion:4,snapshotHeight:'1',snapshotBlockHash:'block-1',snapshotContentRoot:'a'.repeat(64)};
  const view=await page({...v4,transactions:[],nextCursor:'first',scanIncomplete:true},[],false);
  assert.match(view.document.getElementById('txsBody').textContent,/scan.*continue/i);
  assert.equal(view.requests.filter(x=>x.startsWith('/api/txs?limit=25')).length,0);
  await view.older(ok({...v4,transactions:[],nextCursor:'second',scanIncomplete:true}));
  assert.match(view.document.getElementById('txsBody').textContent,/scan.*continue/i);
  await view.older({ok:false,json:async()=>({code:'snapshot_warming'})});
  assert.equal(view.document.getElementById('olderTransactions').hidden,false);
  await view.older(ok({...v4,transactions:[tx('FOUND')],nextCursor:'',scanIncomplete:false}));
  assert.match(view.document.getElementById('txsBody').textContent,/FOUND/);
  assert.equal(view.document.getElementById('olderTransactions').hidden,true);
  assert.match(view.requests.at(-1),/cursor=second/);
});

test('v4 incomplete scan with matches remains manual and rejects unchanged cursor', async () => {
  const v4={cursorVersion:4,snapshotHeight:'1',snapshotBlockHash:'block-1',snapshotContentRoot:'a'.repeat(64)};
  const view=await page({...v4,transactions:[tx('OLD')],nextCursor:'first'});
  await view.older(ok({...v4,transactions:[tx('MATCH')],nextCursor:'second',scanIncomplete:true}));
  assert.match(view.document.getElementById('txsBody').textContent,/OLD/);
  assert.match(view.document.getElementById('txsBody').textContent,/MATCH/);
  assert.match(view.document.getElementById('transactionScanNotice').textContent,/scan.*continue/i);
  assert.equal(view.requests.filter(x=>x.startsWith('/api/txs?limit=25')).length,1);
  await view.older(ok({...v4,transactions:[],nextCursor:'second',scanIncomplete:true}));
  assert.match(view.document.getElementById('txsBody').textContent,/MATCH/);
  assert.equal(view.document.getElementById('olderTransactions').hidden,true);
  assert.match(view.document.getElementById('toast').textContent,/start again/);
});

test('v3 keeps opaque-cursor history pinned across live updates and restarts on invalid cursor', async () => {
 const v3={cursorVersion:3,snapshotHeight:'1',snapshotBlockHash:'block-1'};
 const view=await page({...v3,transactions:[tx('OLD')],nextCursor:'v3-first'});
 view.stream([tx('NEW')]);
 assert.match(view.document.getElementById('txsBody').textContent,/OLD/);
 assert.doesNotMatch(view.document.getElementById('txsBody').textContent,/NEW/);
 await view.older(ok({...v3,transactions:[tx('OLDER')],nextCursor:'v3-second'}));
 assert.match(view.document.getElementById('txsBody').textContent,/OLDER/);
 await view.older({ok:false,status:400,json:async()=>({code:'invalid_cursor'})});
 assert.equal(view.document.getElementById('olderTransactions').hidden,true);
 assert.match(view.document.getElementById('toast').textContent,/start again/i);
});

test('v3 refuses changed snapshot or a fabricated v4 content root', async () => {
 const v3={cursorVersion:3,snapshotHeight:'1',snapshotBlockHash:'block-1'};
 for(const changed of [{snapshotBlockHash:'other'},{snapshotContentRoot:'a'.repeat(64)}]) {
  const view=await page({...v3,transactions:[tx('OLD')],nextCursor:'v3-first'});
  await view.older(ok({...v3,...changed,transactions:[tx('WRONG')],nextCursor:''}));
  assert.match(view.document.getElementById('txsBody').textContent,/OLD/);
  assert.doesNotMatch(view.document.getElementById('txsBody').textContent,/WRONG/);
  assert.equal(view.document.getElementById('olderTransactions').hidden,true);
 }
});
for(const code of ['capacity_exhausted','snapshot_capacity_exhausted','snapshot_unavailable','store_unavailable'])test(`503 ${code} retains transactions and clearly offers same-page retry`,async()=>{
 const view=await page({...v2,transactions:[tx('OLD')],nextCursor:'cursor-old'});
 await view.older({ok:false,status:503,json:async()=>({code,message:'private upstream message'})});
 assert.match(view.document.getElementById('txsBody').textContent,/OLD/);assert.equal(view.document.getElementById('olderTransactions').hidden,false);assert.match(view.document.getElementById('toast').textContent,/retry this page/i);
 await view.older(ok({...v2,transactions:[tx('OLDER')],nextCursor:''})); assert.match(view.requests.at(-1),/cursor=cursor-old/);assert.match(view.document.getElementById('txsBody').textContent,/OLDER/);
});

const blockForPage = height => ({height, hash:'block-'+height, transactions:[], time:'2026-01-01T00:00:00Z'});
test('block store failure retains rows and retries same cursor', async()=>{
 const view=await page({cursorVersion:1,transactions:[tx('OLD')]},[blockForPage(2)],true,'block-old');
 await view.olderBlock({ok:false,status:503,json:async()=>({code:'store_unavailable',message:'private'})});
 assert.match(view.document.getElementById('blocksBody').textContent,/2/);assert.equal(view.document.getElementById('olderBlocks').hidden,false);assert.match(view.document.getElementById('toast').textContent,/retry this page/i);
 await view.olderBlock(ok({cursorVersion:1,blocks:[blockForPage(1)],nextCursor:''}));assert.match(view.requests.at(-1),/cursor=block-old/);assert.match(view.document.getElementById('blocksBody').textContent,/1/);
});
test('expired block cursor stops retry and preserves shown rows', async()=>{
 const view=await page({cursorVersion:1,transactions:[tx('OLD')]},[blockForPage(2)],true,'block-old');
 await view.olderBlock({ok:false,status:400,json:async()=>({code:'invalid_cursor',message:'private'})});
 assert.match(view.document.getElementById('blocksBody').textContent,/2/);assert.equal(view.document.getElementById('olderBlocks').hidden,true);assert.match(view.document.getElementById('toast').textContent,/start again/i);
 const n=view.requests.length;await view.olderBlock(ok({blocks:[blockForPage(1)]}));assert.equal(view.requests.length,n);
});

test('late block error cannot invalidate the current dashboard cursor', async()=>{
 const view=await page({cursorVersion:1,transactions:[tx('OLD')]},[blockForPage(2)],true,'block-old');
 const pendingResult=deferred(), pending=view.olderBlock(pendingResult.promise);
 view.stream([tx('OLD')],[blockForPage(2)]);
 pendingResult.resolve({ok:false,status:400,json:async()=>({code:'invalid_cursor',message:'private'})});await pending;
 assert.equal(view.document.getElementById('olderBlocks').hidden,false);
 await view.olderBlock(ok({cursorVersion:1,blocks:[blockForPage(1)],nextCursor:''}));
 assert.match(view.requests.at(-1),/cursor=block-old/);assert.match(view.document.getElementById('blocksBody').textContent,/1/);
});
