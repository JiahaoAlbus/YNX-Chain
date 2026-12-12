import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const discover=source.match(/^async function discoverListSnapshot\(.*$/m)?.[0],load=source.match(/^async function load\(\).*$/m)?.[0],more=source.match(/^async function loadMore\(\).*$/m)?.[0];
assert.ok(discover&&load&&more);
const snapshot='v1_'+'a'.repeat(64),session={schemaVersion:1,account:'PUBLIC',product:'cloud',scopes:['files.read'],issuedAt:'2025-01-01T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'};

test('null error body preserves the actual HTTP status',async()=>{
 const line=source.match(/^async function api\(.*$/m)?.[0];assert.ok(line);
 const response={ok:false,status:401,headers:new Headers({'content-type':'application/json'}),json:async()=>null};
 const api=Function('fetch','apiBase','state',`return (${line})`)(async()=>response,'/api/v1',{token:'PUBLIC'});
 await assert.rejects(api('/objects'),e=>e.status===401);
 response.json=async()=>{throw Error('PUBLIC malformed')};
 await assert.rejects(api('/objects'),e=>e.status===401&&e.invalidResponse===true);
});

test('session discovery pins endpoint and account; absent header is legacy',async()=>{
 const url='https://public.invalid/api/v1/session',ctx={token:'PUBLIC_TOKEN',account:'PUBLIC'};let body=session,protocol='list-snapshot-v1',actual=url,current=true;
 const fetch=async(path,options)=>{assert.equal(path,url);assert.equal(options.headers.Authorization,'Bearer PUBLIC_TOKEN');return {status:200,url:actual,headers:new Headers({'content-type':'application/json',...(protocol?{'x-cloud-object-protocols':protocol}:{})}),json:async()=>body}};
 const run=Function('fetch','location','apiBase',`return (${discover})`)(fetch,{origin:'https://public.invalid'},'/api/v1');
 assert.equal(await run(ctx,()=>current),true);protocol='';assert.equal(await run(ctx,()=>current),false);
 body={...session,account:'OTHER'};await assert.rejects(run(ctx,()=>current),/session/i);
 body=session;actual='https://other.invalid/api/v1/session';await assert.rejects(run(ctx,()=>current),/session/i);
 actual=url;body={...session,issuedAt:'2098-01-01T00:00:00Z'};await assert.rejects(run(ctx,()=>current),/session/i);
 body={...session,scopes:['files.write']};await assert.rejects(run(ctx,()=>current),/session/i);
 actual=url;current=false;await assert.rejects(run(ctx,()=>current),/session/i);
});

function listingHarness({supported=true,second,first,discoverFn}){
 const context={token:'PUBLIC_TOKEN',account:'PUBLIC'},state={token:context.token,account:context.account,view:'files',parentId:'',objects:[],selected:new Set(),current:null},nodes=new Map(),messages=[],calls=[];
 const $=key=>{if(!nodes.has(key))nodes.set(key,{value:'',hidden:false,disabled:false,textContent:'',dataset:{}});return nodes.get(key)};
 const api=async(path,options)=>{calls.push({path,options});if(calls.length===1)return first??{items:[{id:'one'}],nextCursor:'one',...(supported?{snapshot}:{})};return second(path)};
 const make=Function('state','$','api','workspaceContext','workspaceCurrent','discoverListSnapshot','loadQuota','render','renderAudit','status','clearWorkspace',`let workspacePage=null,workspaceLoadGeneration=0;return {load:(${load}),more:(${more})}`);
 const clearWorkspace=()=>{state.objects=[];state.selected.clear();state.current=null};
 return {state,nodes,messages,calls,app:make(state,$,api,()=>context,()=>true,discoverFn??(async()=>supported),async()=>{},()=>{},()=>{},(m,e)=>messages.push({m,e}),clearWorkspace)};
}

test('snapshot pages retain cursor and snapshot; legacy explicitly falls back',async()=>{
 const h=listingHarness({second:async path=>{assert.match(path,/cursor=one/);assert.ok(path.includes('snapshot='+snapshot));return {items:[{id:'two'}],snapshot}}});
 await h.app.load();await h.app.more();assert.deepEqual(h.state.objects.map(x=>x.id),['one','two']);assert.match(h.calls[0].path,/snapshot=begin/);assert.match(h.messages.at(-1).m,/Snapshot listing/);
 const legacy=listingHarness({supported:false,second:async path=>{assert.doesNotMatch(path,/snapshot=/);return {items:[{id:'two'}]}}});await legacy.app.load();await legacy.app.more();assert.match(legacy.messages.at(-1).m,/Live listing/);
});

test('only original snapshot conflict discards; unrelated conflict keeps partial',async()=>{
 for(const original of [true,false]){
  const h=listingHarness({second:async()=>{const e=Error('PUBLIC conflict');e.status=409;e.body={error:original?'file listing changed; refresh the folder':'other conflict'};throw e}});
  await h.app.load();await h.app.more();
  assert.equal(h.state.objects.length,original?0:1);assert.equal(h.messages.at(-1).e,true);
  assert.match(h.messages.at(-1).m,original?/refresh/i:/PUBLIC conflict/);
 }
});

test('changed or missing snapshot discards the partial listing',async()=>{
 for(const value of [undefined,'v1_'+'b'.repeat(64)]){
  const h=listingHarness({second:async()=>({items:[{id:'two'}],snapshot:value})});await h.app.load();await h.app.more();assert.equal(h.state.objects.length,0);assert.match(h.messages.at(-1).m,/refresh/i);
 }
});

test('a null next-page body discards the partial snapshot',async()=>{
 const h=listingHarness({second:async()=>null});await h.app.load();await h.app.more();
 assert.equal(h.state.objects.length,0);assert.match(h.messages.at(-1).m,/refresh/i);
});

test('malformed successful snapshot page discards, malformed unrelated error stays partial',async()=>{
 for(const status of [200,409]){
  const h=listingHarness({second:async()=>{const e=Error('PUBLIC malformed');e.status=status;e.invalidResponse=true;throw e}});
  await h.app.load();await h.app.more();assert.equal(h.state.objects.length,status===200?0:1);
 }
});

test('missing first snapshot cannot leave an old listing visible',async()=>{
 const h=listingHarness({first:{items:[{id:'one'}],nextCursor:'one'},second:async()=>{throw Error('unexpected')}});
 h.state.objects=[{id:'old'}];h.state.selected.add('old');h.state.current={id:'old'};
 await h.app.load();assert.equal(h.state.objects.length,0);assert.equal(h.state.selected.size,0);assert.match(h.messages.at(-1).m,/snapshot unavailable/i);
});

test('view change during discovery prevents the original page request',async()=>{
 let release,started;const entered=new Promise(resolve=>{started=resolve}),pending=new Promise(resolve=>{release=resolve});
 const h=listingHarness({discoverFn:async()=>{started();return pending},second:async()=>{throw Error('unexpected')}});
 const task=h.app.load();await entered;h.state.view='recent';release(true);await task;assert.equal(h.calls.length,0);
});

test('view change during failed discovery does not report the old error',async()=>{
 let reject,started;const entered=new Promise(resolve=>{started=resolve}),pending=new Promise((_,r)=>{reject=r});
 const h=listingHarness({discoverFn:async()=>{started();return pending},second:async()=>{throw Error('unexpected')}});
 const task=h.app.load();await entered;h.state.view='recent';reject(Error('PUBLIC old selection failure'));await task;
 assert.equal(h.calls.length,0);assert.equal(h.messages.length,0);
});

test('expired or denied next page clears only the current listing',async()=>{
 for(const code of [401,403]){
  const h=listingHarness({second:async()=>{const e=Error('PUBLIC denied');e.status=code;throw e}});
  await h.app.load();h.state.selected.add('one');h.state.current={id:'one'};await h.app.more();
  assert.equal(h.state.objects.length,0);assert.equal(h.state.selected.size,0);assert.equal(h.state.current,null);assert.equal(h.nodes.get('#load-more').hidden,true);
  if(code===401)assert.equal(h.state.token,'');
 }
});
