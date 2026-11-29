const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const {test}=require('node:test'),{parseHTML}=require('linkedom');
const html=fs.readFileSync(path.join(__dirname,'web.go'),'utf8').match(/const indexHTML = `([\s\S]*?)`\s*$/)[1];
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
const bad=(status,code)=>({ok:false,status,json:async()=>({code,message:'private upstream message'})});
const ok=data=>({ok:true,status:200,json:async()=>data});
const activity=(hash,cursor='older')=>({cursorVersion:1,transactions:[{hash,type:'transfer',amount:1}],fundsFlow:{inboundYnxt:1,outboundYnxt:0},nextCursor:cursor});
const detail=(account,hash,cursor='older')=>({account:{address:account},activity:activity(hash,cursor)});
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
function setup(){
 const {window}=parseHTML(html),{document}=window,location={pathname:'/'},queue=[],calls=[],timers=[];
 Object.assign(window,{setTimeout:fn=>(timers.push(fn),timers.length),clearTimeout(){},setInterval:()=>1,clearInterval(){},location});
 const fetch=async url=>{if(!url.startsWith('/api/accounts/')&&!url.startsWith('/api/search?'))return new Promise(()=>{});calls.push(url);const item=queue.shift();assert(item,'unexpected '+url);assert.match(url,item.path);return item.response};
 const context={window,document,location,fetch,history:{pushState(){},replaceState(){}},navigator:{},localStorage:{getItem:()=> 'en',setItem(){}},URL,Intl,Date,console,requestAnimationFrame(){}};
 vm.createContext(context);vm.runInContext(script+'\n;globalThis.testAPI={showDrawer,closeDrawer,search};',context);
 const open=(name='alice')=>context.testAPI.showDrawer('account',name,detail(name,name==='alice'?'A1':'B1'));
 const click=element=>document.getElementById('detailContent').onclick({target:element});
 const more=()=>click(document.querySelector('[data-activity-cursor]'));
 const restart=()=>click(document.querySelector('[data-restart-account]'));
 return {document,queue,calls,timers,open,more,restart,click,api:context.testAPI};
}
for(const code of ['invalid_cursor','legacy_cursor_expired'])test(`${code} retains rows and shows a persistent explicit restart`,async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity/,response:bad(400,code)});await v.more();
 assert.match(v.document.getElementById('detailContent').textContent,/A1/);
 assert.equal(Boolean(v.document.querySelector('[data-activity-cursor]')),false);
 for(const fn of [...v.timers])fn();
 assert.match(v.document.getElementById('detailContent').textContent,/start again/i);
 assert.ok(v.document.querySelector('[data-restart-account]'));
});
test('temporary failure retains the same cursor and a retry appends its page',async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity/,response:bad(503,'indexer_unavailable')});await v.more();
 assert.equal(v.document.querySelector('[data-activity-cursor]').disabled,false);assert.equal(Boolean(v.document.querySelector('[data-restart-account]')),false);
 v.queue.push({path:/alice\/activity.*cursor=older/,response:ok(activity('A2',''))});await v.more();
 assert.match(v.document.getElementById('detailContent').textContent,/A1/);assert.match(v.document.getElementById('detailContent').textContent,/A2/);
});
test('a non-400 error claiming invalid cursor is retryable, not an expiration',async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity/,response:bad(503,'invalid_cursor')});await v.more();
 assert.ok(v.document.querySelector('[data-activity-cursor]'));assert.equal(Boolean(v.document.querySelector('[data-restart-account]')),false);
});
test('an unrelated 400 remains retryable and does not disclose its message',async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity/,response:bad(400,'invalid_address')});await v.more();
 assert.ok(v.document.querySelector('[data-activity-cursor]'));assert.equal(Boolean(v.document.querySelector('[data-restart-account]')),false);assert.doesNotMatch(v.document.getElementById('toast').textContent,/private upstream/);
});
test('restart failure preserves rows and success deliberately reloads the same account',async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity/,response:bad(400,'invalid_cursor')});await v.more();
 v.queue.push({path:/^\/api\/accounts\/alice$/,response:bad(503,'indexer_unavailable')});await v.restart();
 assert.match(v.document.getElementById('detailContent').textContent,/A1/);assert.equal(v.document.querySelector('[data-restart-account]').disabled,false);
 v.queue.push({path:/^\/api\/accounts\/alice$/,response:ok(detail('alice','FRESH',''))});await v.restart();
 assert.match(v.document.getElementById('detailContent').textContent,/FRESH/);assert.equal(Boolean(v.document.querySelector('[data-restart-account]')),false);
});
test('restart rejects a different returned account',async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity/,response:bad(400,'invalid_cursor')});await v.more();
 v.queue.push({path:/^\/api\/accounts\/alice$/,response:ok(detail('bob','WRONG',''))});await v.restart();
 assert.match(v.document.getElementById('detailContent').textContent,/A1/);assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/WRONG/);assert.ok(v.document.querySelector('[data-restart-account]'));
});
test('restart rejects an incomplete account activity response and keeps the original',async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity/,response:bad(400,'invalid_cursor')});await v.more();
 v.queue.push({path:/^\/api\/accounts\/alice$/,response:ok({account:{address:'alice'},activity:{transactions:[]}})});await v.restart();
 assert.match(v.document.getElementById('detailContent').textContent,/A1/);assert.ok(v.document.querySelector('[data-restart-account]'));
});
for(const mode of ['failure','success'])test(`late ${mode} from prior account cannot affect the newly selected account`,async()=>{
 const v=setup();v.open();const wait=deferred();v.queue.push({path:/alice\/activity/,response:wait.promise});const pending=v.more();v.open('bob');
 wait.resolve(mode==='failure'?bad(400,'invalid_cursor'):ok(activity('STALE','')));await pending;
 assert.match(v.document.getElementById('detailContent').textContent,/B1/);assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/A1|STALE|start again/i);
});
test('closing while a continuation is pending cannot reopen the drawer',async()=>{
 const v=setup();v.open();const wait=deferred();v.queue.push({path:/alice\/activity/,response:wait.promise});const pending=v.more();v.api.closeDrawer();
 wait.resolve(ok(activity('STALE','')));await pending;assert.equal(v.document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'true');
});
test('a pending restart cannot replace a newer account and duplicate clicks issue one request',async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity/,response:bad(400,'invalid_cursor')});await v.more();
 const button=v.document.querySelector('[data-restart-account]'),wait=deferred();v.queue.push({path:/^\/api\/accounts\/alice$/,response:wait.promise});
 const pending=v.click(button);await v.click(button);assert.equal(v.calls.filter(url=>url==='/api/accounts/alice').length,1);v.open('bob');
 wait.resolve(ok(detail('alice','STALE','')));await pending;assert.match(v.document.getElementById('detailContent').textContent,/B1/);assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/STALE/);
});
test('an old continuation cannot contaminate a new search while it is still loading',async()=>{
 const v=setup();v.open();const old=deferred(),lookup=deferred();v.queue.push({path:/alice\/activity/,response:old.promise});const pending=v.more();
 v.queue.push({path:/^\/api\/search\?q=bob$/,response:lookup.promise});const search=v.api.search('bob');
 old.resolve(bad(400,'invalid_cursor'));await pending;assert.equal(Boolean(v.document.querySelector('[data-restart-account]')),false);
 v.queue.push({path:/^\/api\/accounts\/bob$/,response:ok(detail('bob','B1',''))});lookup.resolve(ok({type:'account',path:'/api/accounts/bob'}));await search;
 assert.match(v.document.getElementById('detailContent').textContent,/B1/);assert.doesNotMatch(v.document.getElementById('detailContent').textContent,/A1|start again/i);
});
test('closing during restart cannot reopen the old account',async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity/,response:bad(400,'invalid_cursor')});await v.more();
 const wait=deferred();v.queue.push({path:/^\/api\/accounts\/alice$/,response:wait.promise});const pending=v.restart();v.api.closeDrawer();
 wait.resolve(ok(detail('alice','STALE','')));await pending;assert.equal(v.document.getElementById('detailBackdrop').getAttribute('aria-hidden'),'true');
});
for(const code of ['capacity_exhausted','snapshot_capacity_exhausted','snapshot_unavailable','store_unavailable'])test(`503 ${code} keeps account history and clearly offers retry`,async()=>{
 const v=setup();v.open();v.queue.push({path:/alice\/activity.*cursor=older/,response:bad(503,code)});await v.more();
 assert.match(v.document.getElementById('detailContent').textContent,/A1/);assert.equal(v.document.querySelector('[data-activity-cursor]').disabled,false);assert.equal(v.document.querySelector('[data-restart-account]'),null);
 assert.match(v.document.getElementById('toast').textContent,/retry this page/i);
 v.queue.push({path:/alice\/activity.*cursor=older/,response:ok(activity('A2',''))});await v.more();assert.match(v.document.getElementById('detailContent').textContent,/A1/);assert.match(v.document.getElementById('detailContent').textContent,/A2/);
});
