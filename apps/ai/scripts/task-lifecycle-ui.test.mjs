import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

// Run the normal app script and its DOM handlers, including api/aiRequest.
const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8');
const task={id:'task-original',account:'account-a',conversationId:'conversation-a',holder:'device-a',revision:1,generation:1,status:'DRAFT'};
const reply=(data,status=200)=>({ok:status<400,status,json:async()=>data});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
function harness(){
 const nodes=new Map(),storage=new Map([['ynx-ai-token','test-session'],['ynx-ai-account','account-a'],['ynx-ai-device','device-a']]),calls=[];
 function node(id){if(!nodes.has(id))nodes.set(id,{textContent:'',innerHTML:'',value:'',hidden:false,disabled:false,dataset:{},style:{},classList:{add(){},remove(){},toggle(){}},listeners:{},addEventListener(name,fn){this.listeners[name]=fn},focus(){}});return nodes.get(id)}
 let respond=()=>{throw new Error('Unexpected task request')};
 const context=vm.createContext({document:{documentElement:{lang:'en'},querySelector:id=>id==='#private-status'?null:node(id),querySelectorAll:()=>[]},sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},localStorage:{getItem:()=>null,setItem(){}},location:{origin:'https://ai.invalid',pathname:'/'},URL,AbortController,TextDecoder,queueMicrotask,matchMedia:()=>({matches:false}),setTimeout:()=>0,clearTimeout(){},addEventListener(){},fetch:async(path,options={})=>{if(path==='/api/public-status')return reply({gatewayReady:false});calls.push({path,options});return respond(path,options)}});
 vm.runInContext(source,context);
 const run=code=>vm.runInContext(code,context);
 run("state.conversationId='conversation-a';resetTaskUI()");
 return {node,calls,storage,run,setRespond:fn=>respond=fn,click:id=>node(id).onclick()};
}
function projection(extra={}){return {...task,cursor:1,latestCursor:1,changed:true,hasMore:false,events:[{sequence:1,type:'task_created',objectId:task.id}],steps:[],...extra}}

test('explicit create, paged projection, unchanged read and CAS cancellation use original authenticated endpoints',async()=>{
 const h=harness();assert.equal(h.calls.length,0);
 let page=0;
 h.setRespond((path,options)=>{
  assert.equal(options.headers.Authorization,'Bearer test-session');assert.equal(options.headers['X-YNX-Device-ID'],'device-a');
  if(path==='/api/tasks'){assert.equal(options.method,'POST');assert.deepEqual(JSON.parse(options.body),{conversationId:task.conversationId});return reply(task)}
  if(path==='/api/tasks/task-original/cancel'){assert.deepEqual(JSON.parse(options.body),{revision:4,generation:1});return reply({task:{...task,revision:5,status:'RECONCILING'},futureDispatchClosed:true,remoteRollback:false})}
  page++;
  assert.equal(path,`/api/tasks/task-original?afterCursor=${[0,100,101][page-1]}`);
  if(page===1)return reply(projection({revision:4,cursor:100,latestCursor:101,hasMore:true,events:Array.from({length:100},(_,i)=>({sequence:i+1,type:'source_ref',objectId:`ref-${i}`})),steps:[{id:'step-original',status:'UNKNOWN',toolStep:{operationId:'operation-original',toolId:'source-only'},payloadPreview:'DO-NOT-RENDER'}]}));
  return reply(projection({revision:4,cursor:101,latestCursor:101,changed:page===2,events:page===2?[{sequence:101,type:'source_ref',objectId:'last-ref'}]:[]}));
 });
 await h.click('#task-create');assert.match(h.node('#task-summary').textContent,/DRAFT/);
 await h.click('#task-refresh');assert.match(h.node('#task-steps').textContent,/UNKNOWN.*operation-original/);assert.doesNotMatch(h.node('#task-steps').textContent,/DO-NOT-RENDER/);
 await h.click('#task-refresh');await h.click('#task-refresh');assert.match(h.node('#task-summary').textContent,/cursor 101 \/ 101.*changed false/);assert.equal(h.node('#task-events').textContent.split('\n').length,101);
 await h.click('#task-cancel');assert.match(h.node('#task-notice').textContent,/UNKNOWN.*reconciliation.*not rolled back/);assert.equal(h.node('#task-cancel').disabled,true);
 assert.equal(h.run("privateScope('/api/tasks/task-original/cancel')"),'ai:permissions');assert.equal(h.run("privateScope('/api/tasks/task-original?afterCursor=0')"),'ai:conversations');
});

test('stale create is retained in original history without touching switched conversation',async()=>{
 const h=harness(),wait=deferred();h.setRespond(()=>wait.promise);
 const pending=h.click('#task-create');h.run("state.conversationId='conversation-b';resetTaskUI()");wait.resolve(reply(task));await pending;
 assert.equal(h.run('taskUI.task'),null);assert.doesNotMatch(h.node('#task-history').innerHTML,/task-original/);
 h.run("state.conversationId='conversation-a';resetTaskUI()");assert.match(h.node('#task-history').innerHTML,/task-original/);
 h.setRespond(()=>reply(projection()));await h.node('#task-history').onchange({target:{value:task.id}});assert.equal(h.calls.at(-1).path,'/api/tasks/task-original?afterCursor=0');
});

test('stale read and cancel cannot restore task after conversation switch or logout',async()=>{
 for(const operation of ['#task-refresh','#task-cancel']){
  const h=harness();h.setRespond(()=>reply(task));await h.click('#task-create');const wait=deferred();h.setRespond(()=>wait.promise);
  const pending=h.click(operation);
  if(operation==='#task-refresh')h.run("state.conversationId='conversation-b';resetTaskUI()");else h.run('clearAISession()');
  wait.resolve(reply(operation==='#task-refresh'?projection():{task:{...task,status:'CANCELLED',revision:2},futureDispatchClosed:true,remoteRollback:false}));await pending;
  assert.equal(h.run('taskUI.task'),null);assert.doesNotMatch(h.node('#task-summary').textContent,/task-original/);
 }
});

test('UNKNOWN create is never retried; conflicting cancel requires readback without claiming rollback',async()=>{
 const h=harness();h.setRespond(()=>{throw new Error('Transport unavailable')});await h.click('#task-create');await h.click('#task-create');assert.equal(h.calls.length,1);assert.equal(h.node('#task-create').disabled,true);assert.equal([...h.storage.values()].some(v=>String(v).includes('"pending":true')),true);
 const c=harness();c.setRespond(()=>reply(task));await c.click('#task-create');c.setRespond(()=>reply({error:'task cancellation was not accepted'},409));await c.click('#task-cancel');assert.equal(c.node('#task-cancel').disabled,true);assert.match(c.node('#task-notice').textContent,/unconfirmed.*Refresh.*UNKNOWN/);c.setRespond(()=>reply(projection({revision:2})));await c.click('#task-refresh');assert.equal(c.node('#task-cancel').disabled,false);
});

test('task history survives session clearing and a fresh app instance without crossing accounts',async()=>{
 const h=harness();h.setRespond(()=>reply(task));await h.click('#task-create');h.run('clearAISession()');assert.equal(h.run('taskUI.task'),null);
 h.run("state.token='new-session';state.account='account-b';state.deviceId='device-a';state.conversationId='conversation-a';resetTaskUI()");assert.doesNotMatch(h.node('#task-history').innerHTML,/task-original/);
 h.run("state.account='account-a';resetTaskUI();taskHistory.clear();renderTaskUI()");assert.match(h.node('#task-history').innerHTML,/task-original/);
 h.run("document.documentElement.lang='zh-CN';renderTaskUI()");assert.equal(h.node('#task-create').textContent,'创建任务');
});

// Regression evidence for the remaining first-message path: sendPrompt assigns
// the newly created conversation ID before selectConversation refreshes it.
test('newly generated conversation exposes task panel on its same-ID refresh',async()=>{
 const h=harness();h.run("state.conversationId='';resetTaskUI();state.conversationId='conversation-a'");
 h.setRespond(path=>{
  assert.equal(path,'/api/conversations/conversation-a');
  return reply({conversation:{id:'conversation-a',title:'New conversation',archived:false,messageCount:0,retentionDays:30},messages:[]});
 });
 await h.run("selectConversation('conversation-a')");
 assert.equal(h.node('#task-panel').hidden,false,'Task panel must become visible for the conversation created by the first message');
});

test('task discovery pages real session list and keeps UNKNOWN create unresolved',async()=>{
 const h=harness();h.setRespond(()=>{throw new Error('connection lost')});await h.click('#task-create');
 const original={...task,id:'task-a'},other={...task,id:'task-b',conversationId:'conversation-b'};
 let calls=0;h.setRespond((path,options)=>{assert.equal(options.headers.Authorization,'Bearer test-session');calls++;
  if(calls===1){assert.equal(path,'/api/tasks');return reply({tasks:[original,other],nextId:'task-b',hasMore:true})}
  assert.equal(path,'/api/tasks?afterId=task-b');return reply({tasks:[{...task,id:'task-c'}],nextId:'task-c',hasMore:false});});
 await h.click('#task-discover');assert.match(h.node('#task-history').innerHTML,/task-a/);assert.doesNotMatch(h.node('#task-history').innerHTML,/task-b/);assert.match(h.node('#task-notice').textContent,/UNKNOWN/);assert.equal(h.node('#task-create').disabled,true);
 await h.click('#task-discover');assert.match(h.node('#task-history').innerHTML,/task-c/);assert.equal(h.node('#task-create').disabled,true);assert.equal(calls,2);
});

test('discovery fences stale response and rejects invalid cursor without losing old IDs',async()=>{
 const h=harness(),wait=deferred();h.setRespond(()=>reply(task));await h.click('#task-create');
 h.setRespond(()=>wait.promise);const pending=h.click('#task-discover');h.run("state.conversationId='conversation-b';resetTaskUI()");wait.resolve(reply({tasks:[{...task,id:'task-z'}],hasMore:false}));await pending;
 assert.doesNotMatch(h.node('#task-history').innerHTML,/task-z/);h.run("state.conversationId='conversation-a';resetTaskUI()");
 h.setRespond(()=>reply({tasks:[{...task,id:'task-z'}],nextId:'task-a',hasMore:true}));await h.click('#task-discover');assert.match(h.node('#task-notice').textContent,/Invalid task list/);assert.match(h.node('#task-history').innerHTML,/task-original/);assert.doesNotMatch(h.node('#task-history').innerHTML,/task-z/);
});

test('historical holder projection remains visible but cannot be cancelled',async()=>{
 const h=harness();h.setRespond(()=>reply(task));await h.click('#task-create');
 h.setRespond(()=>reply(projection({holder:'device-b',recoveryOnly:true})));await h.click('#task-refresh');assert.equal(h.node('#task-cancel').disabled,true);assert.match(h.node('#task-notice').textContent,/Read-only history/);
 const count=h.calls.length;await h.click('#task-cancel');assert.equal(h.calls.length,count);
});

test('ambiguous HTTP 408 creation does not permit replay',async()=>{
 const h=harness();h.setRespond(()=>reply({error:'timeout'},408));await h.click('#task-create');await h.click('#task-create');assert.equal(h.calls.length,1);assert.equal(h.node('#task-create').disabled,true);assert.match(h.node('#task-notice').textContent,/UNKNOWN/);
});


test('missing account or device cannot create, discover, read, or cancel',async()=>{
 for(const field of ['account','deviceId']){
  const h=harness();h.run(`state.${field}='';renderTaskUI()`);assert.equal(h.node('#task-panel').hidden,true);
  await h.click('#task-create');await h.click('#task-discover');await h.click('#task-refresh');await h.click('#task-cancel');assert.equal(h.calls.length,0);
 }
});


test('server 404 during creation retains UNKNOWN and blocks replay',async()=>{
 const h=harness();h.setRespond(()=>reply({error:'owned conversation is required'},404));await h.click('#task-create');await h.click('#task-create');
 assert.equal(h.calls.length,1);assert.equal(h.node('#task-create').disabled,true);assert.match(h.node('#task-notice').textContent,/UNKNOWN/);
});

test('creation cannot be sent if pending marker cannot be saved',async()=>{
 const h=harness();h.run("sessionStorage.setItem=()=>{throw new Error('storage unavailable')}");
 await h.click('#task-create');assert.equal(h.calls.length,0);assert.match(h.node('#task-notice').textContent,/pending marker could not be saved/);
});
