// Run after npm ci --ignore-scripts --prefix internal/explorer.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test');
const {parseHTML}=require('linkedom');
const html=fs.readFileSync(path.join(__dirname,'web.go'),'utf8').match(/const indexHTML = `([\s\S]*?)`\s*$/)[1];
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const ok=data=>({ok:true,json:async()=>data});
const failed={ok:false,json:async()=>({code:'unavailable'})};
const tx=hash=>({hash,from:'alice',to:'bob',type:'transfer',amount:1,fee:0});
const meta={cursorVersion:2,snapshotHeight:'1',snapshotBlockHash:'block-1'};
const summary={network:{name:'test',chainId:'1'},wallet:{chainIdHex:'0x1'},rpcHeight:0,lastCheckedAt:'2026-01-01T00:00:00Z',ok:true,syncLagBlocks:0};
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
async function page(){
  const {window}=parseHTML(html),{document}=window,handlers={},queue=new Map();
  let source;
  class EventSource{constructor(){source=this;} addEventListener(name,handler){handlers[name]=handler;}}
  Object.assign(window,{EventSource,setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){}});
  Object.defineProperty(document.getElementById('txFilter'),'value',{value:'all',writable:true});
  const response={ '/api/summary':ok(summary),'/api/blocks/latest?limit=12':ok({blocks:[]}),'/api/txs?limit=12':ok({...meta,transactions:[tx('INITIAL')],nextCursor:'initial-cursor'}),'/api/validators':ok({}),'/api/resource-market/analytics':ok({}),'/api/accounts?limit=10':ok({accounts:[]}) };
  const fetch=async url=>{const items=queue.get(url);return items&&items.length?await items.shift():response[url]||failed;};
  const location={pathname:'/'};
  const context={document,window,fetch,EventSource,localStorage:{getItem:()=> 'en',setItem(){}},location,history:{pushState(){},replaceState(){}},navigator:{},URL,Intl,Date,console,requestAnimationFrame(){}};
  vm.createContext(context);vm.runInContext(script+'\n;globalThis.testAPI={load,showLoadError};',context);await tick();
  assert.match(document.getElementById('txsBody').textContent,/INITIAL/);
  return {document,api:context.testAPI,enqueue:(url,...items)=>queue.set(url,items),stream:(transactions)=>handlers.dashboard({data:JSON.stringify({summary,blocks:[],transactions,validators:{},resources:{}})}),streamError:()=>handlers['upstream-error']({data:JSON.stringify({message:'unavailable'})}),disconnect:()=>source.onerror()};
}

test('a late older refresh cannot replace a completed newer refresh',async()=>{
  const v=await page(),slow=deferred();v.enqueue('/api/txs?limit=12',slow.promise,ok({...meta,transactions:[tx('NEWER')],nextCursor:'new-cursor'}));
  const older=v.api.load();const newer=v.api.load();await newer;
  slow.resolve(ok({...meta,transactions:[tx('OLDER')],nextCursor:'old-cursor'}));await older;
  assert.match(v.document.getElementById('txsBody').textContent,/NEWER/);assert.doesNotMatch(v.document.getElementById('txsBody').textContent,/OLDER/);
});

test('failure from an older refresh cannot mark a newer successful refresh degraded',async()=>{
  const v=await page(),slow=deferred();v.enqueue('/api/txs?limit=12',slow.promise,ok({...meta,transactions:[tx('NEWER')],nextCursor:'new-cursor'}));
  const older=v.api.load().catch(v.api.showLoadError);const newer=v.api.load().catch(v.api.showLoadError);await newer;
  slow.resolve(failed);await older;
  assert.match(v.document.getElementById('txsBody').textContent,/NEWER/);assert.match(v.document.getElementById('statusText').textContent,/operational/i);
});

test('a refresh started before a live event cannot replace its new transactions',async()=>{
  const v=await page(),slow=deferred();v.enqueue('/api/txs?limit=12',slow.promise);
  const older=v.api.load();v.stream([tx('LIVE')]);
  slow.resolve(ok({...meta,transactions:[tx('OLDER')],nextCursor:'old-cursor'}));await older;
  assert.match(v.document.getElementById('txsBody').textContent,/LIVE/);assert.doesNotMatch(v.document.getElementById('txsBody').textContent,/OLDER/);
});

test('a refresh started before an upstream error cannot conceal the newer failure',async()=>{
  const v=await page(),slow=deferred();v.enqueue('/api/txs?limit=12',slow.promise);
  const older=v.api.load();v.streamError();assert.match(v.document.getElementById('statusText').textContent,/degraded/i);
  slow.resolve(ok({...meta,transactions:[tx('OLDER')],nextCursor:'old-cursor'}));await older;
  assert.match(v.document.getElementById('statusText').textContent,/degraded/i);
  assert.doesNotMatch(v.document.getElementById('txsBody').textContent,/OLDER/);
});

test('a live event does not strand an independently completed account leaderboard',async()=>{
  const v=await page(),slow=deferred();v.enqueue('/api/accounts?limit=10',slow.promise);
  const pending=v.api.load();v.stream([tx('LIVE')]);
  slow.resolve(ok({accounts:[{address:'ACCOUNT-A',balance:1,staked:0}],total:1}));await pending;
  assert.match(v.document.getElementById('txsBody').textContent,/LIVE/);
  assert.match(v.document.getElementById('accountsBody').textContent,/ACCOUNT-A/);
});

test('late leaderboard from an older refresh cannot overwrite a newer leaderboard',async()=>{
  const v=await page(),slow=deferred();v.enqueue('/api/accounts?limit=10',slow.promise,ok({accounts:[{address:'ACCOUNT-NEW',balance:1,staked:0}],total:1}));
  const older=v.api.load();const newer=v.api.load();await newer;
  slow.resolve(ok({accounts:[{address:'ACCOUNT-OLD',balance:1,staked:0}],total:1}));await older;
  assert.match(v.document.getElementById('accountsBody').textContent,/ACCOUNT-NEW/);
  assert.doesNotMatch(v.document.getElementById('accountsBody').textContent,/ACCOUNT-OLD/);
});

test('an upstream error prevents an older pending leaderboard from appearing current',async()=>{
  const v=await page(),slow=deferred();v.enqueue('/api/accounts?limit=10',slow.promise);
  const pending=v.api.load();v.streamError();
  slow.resolve(ok({accounts:[{address:'STALE-ACCOUNT',balance:1,staked:0}],total:1}));await pending;
  assert.doesNotMatch(v.document.getElementById('accountsBody').textContent,/STALE-ACCOUNT/);
  assert.match(v.document.getElementById('statusText').textContent,/degraded/i);
});

test('disconnect allows manual refresh while discarding an older pending request',async()=>{
  const v=await page(),slow=deferred();v.enqueue('/api/txs?limit=12',slow.promise);
  const older=v.api.load();assert.equal(v.document.getElementById('refreshButton').disabled,true);
  v.disconnect();assert.equal(v.document.getElementById('refreshButton').disabled,false);
  const fresh=v.api.load();await fresh;
  slow.resolve(ok({...meta,transactions:[tx('OLDER')],nextCursor:'old-cursor'}));await older;
  assert.doesNotMatch(v.document.getElementById('txsBody').textContent,/OLDER/);
  assert.match(v.document.getElementById('statusText').textContent,/operational/i);
});


test('the current refresh failure still displays a degraded state and permits retry',async()=>{
  const v=await page();v.enqueue('/api/txs?limit=12',failed);
  await v.api.load().catch(v.api.showLoadError);
  assert.match(v.document.getElementById('statusText').textContent,/degraded/i);
  assert.equal(v.document.getElementById('refreshButton').disabled,false);
  await v.api.load();assert.match(v.document.getElementById('statusText').textContent,/operational/i);
});
