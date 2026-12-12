import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('unknown original sharing state removes old controls and does not issue a mutation',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function showShare\(\).*$/m);assert.ok(match);
 let value='old',writes=0;const root={children:[{old:true}],set textContent(v){value=v;this.children=[]},get textContent(){return value},replaceChildren(...items){this.children=items},append(...items){this.children.push(...items)}};
 const dialog={open:true},owner={id:'PUBLIC'},state={current:owner},context={token:'PUBLIC_TOKEN',account:'PUBLIC_OWNER'};
 const api=async(path,options)=>{if(options.method){writes++;throw Error('unexpected mutation')}if(path.endsWith('/grants')){const e=Error('Share access status unavailable; original commit outcome UNKNOWN');e.status=503;e.body={outcome:'UNKNOWN'};throw e}return []};
 const make=Function('state','workspaceContext','workspaceCurrent','$','api','document','status',`let shareLoadGeneration=0;const pendingRevocations=new Set();return (${match[0]})`);
 const show=make(state,()=>context,()=>true,q=>q==='#share-dialog'?dialog:root,api,{},()=>{});
 await show();assert.equal(root.children.length,0);assert.match(root.textContent,/UNKNOWN/);assert.equal(writes,0);
});
import {cloudShareURL} from '../web/share-url.js';

test('share link points to the Cloud page, not the API response',()=>{
 const token='share_'+'a'.repeat(24),location={origin:'https://web4.ynxweb4.com',pathname:'/cloud/'};
 assert.equal(cloudShareURL(location,token),`https://web4.ynxweb4.com/cloud/?share=${token}`);
 assert.equal(cloudShareURL({...location,pathname:'/cloud/index.html'},token),`https://web4.ynxweb4.com/cloud/?share=${token}`);
 assert.throws(()=>cloudShareURL(location,'invalid'),/Invalid/);
});

test('created original link remains available when the clipboard is unavailable',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function createLink\(\).*$/m);assert.ok(match);
 const token='share_'+'a'.repeat(24),owner={id:'PUBLIC'},state={current:owner},context={token:'PUBLIC_TOKEN',account:'PUBLIC_OWNER'},messages=[];let sent=0;
 const create=Function('state','workspaceContext','workspaceCurrent','api','cloudShareURL','location','navigator','status','pendingLinkCreates',`return (${match[0]})`)(state,()=>context,()=>true,async(_path,options)=>{sent++;return {token,link:{id:'link_'+'b'.repeat(24),objectId:owner.id,createdBy:context.account,role:'viewer',expiresAt:JSON.parse(options.body).expiresAt,createdAt:'2026-11-28T00:00:00Z'}};},cloudShareURL,{origin:'https://web4.ynxweb4.com',pathname:'/cloud/'},{},message=>messages.push(message),new Set());
 await create();assert.equal(sent,1);assert.match(messages[0],new RegExp(`cloud/\\?share=${token}`));assert.doesNotMatch(messages[0],/outcome may be unknown/);
});

test('an ambiguous create is not repeated during the current page lifetime',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function createLink\(\).*$/m);assert.ok(match);
 const owner={id:'PUBLIC'},state={current:owner},context={token:'PUBLIC_TOKEN',account:'PUBLIC_OWNER'},messages=[];let sent=0;
 const create=Function('state','workspaceContext','workspaceCurrent','api','cloudShareURL','location','navigator','status','pendingLinkCreates',`return (${match[0]})`)(state,()=>context,()=>true,async()=>{sent++;throw Error('PUBLIC lost acknowledgement');},cloudShareURL,{origin:'https://web4.ynxweb4.com',pathname:'/cloud/'},{},message=>messages.push(message),new Set());
 await create();await create();assert.equal(sent,1);assert.match(messages[1],/unknown/);
});

test('share creation copies only a response bound to the selected owner and request',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function createLink\(\).*$/m);assert.ok(match);
 const cases=['object','creator','role','expiry','id','revoked','createdAt','missing','token','selection','valid'];
 for(const scenario of cases){
  const owner={id:'obj_public'},state={current:owner},context={token:'PUBLIC_TOKEN',account:'ynx1publiccloudowner000000000001'},messages=[],copies=[],pending=new Set();let calls=0;
  const api=async(_path,options)=>{calls++;const selected=JSON.parse(options.body),link={id:'link_'+'a'.repeat(24),objectId:owner.id,createdBy:context.account,role:'viewer',expiresAt:selected.expiresAt,createdAt:'2026-11-28T00:00:00Z'};
   if(scenario==='object')link.objectId='obj_other';if(scenario==='creator')link.createdBy='ynx1otherpublicowner00000000001';if(scenario==='role')link.role='editor';if(scenario==='expiry')link.expiresAt=new Date(Date.parse(selected.expiresAt)+1000).toISOString();if(scenario==='id')link.id='link_bad';if(scenario==='revoked')link.revokedAt='2026-11-28T00:00:00Z';if(scenario==='createdAt')link.createdAt='invalid';if(scenario==='selection')owner.id='obj_other';return {link:scenario==='missing'?undefined:link,token:scenario==='token'?'invalid':'share_'+'b'.repeat(24)};};
  const create=Function('state','workspaceContext','workspaceCurrent','api','cloudShareURL','location','navigator','status','pendingLinkCreates',`return (${match[0]})`)(state,()=>context,()=>true,api,cloudShareURL,{origin:'https://cloud.example.invalid',pathname:'/cloud/'},{clipboard:{writeText:async value=>copies.push(value)}},message=>messages.push(message),pending);
  await create();if(scenario==='valid'){assert.equal(copies.length,1);assert.equal(pending.size,0)}else{assert.equal(copies.length,0,scenario);assert.equal(pending.size,1,scenario);if(scenario==='selection')owner.id='obj_public';await create();assert.equal(calls,1,scenario);assert.match(messages.at(-1),/unknown/)}
 }
});

test('access controls render text and can refresh an already open dialog',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function showShare\(\).*$/m);assert.ok(match);
 const element=()=>({children:[],textContent:'',append(...x){this.children.push(...x)},replaceChildren(...x){this.children=[...x]}}),root=element(),dialog={open:false,showModal(){if(this.open)throw Error('already open');this.open=true;}},owner={id:'PUBLIC'},state={current:owner};let generation=0;
 const calls=[],messages=[],document={createElement:()=>element(),createTextNode:text=>({textContent:text})};let bad=false;const api=async(path,options)=>{calls.push([path,options]);if(options.method==='DELETE')return {id:'grant_1',objectId:bad?'OTHER':'PUBLIC',revokedAt:'2026-01-01T00:00:00Z'};return path.endsWith('/grants')?[{id:'grant_1',principal:'<img src=x>',role:'viewer'}]:[];};
 const show=Function('state','workspaceContext','workspaceCurrent','$','api','document','status',`let shareLoadGeneration=0;const pendingRevocations=new Set(); return (${match[0]})`)(state,()=>({token:'PUBLIC',account:'PUBLIC_OWNER'}),()=>true,q=>q==='#share-dialog'?dialog:root,api,document,m=>messages.push(m));
 await show();assert.equal(root.children[0].children[0].textContent,'<img src=x> · viewer');const button=root.children[0].children.at(-1);assert.equal(button.type,'button');await button.onclick();assert.ok(calls.some(([path,options])=>path==='/objects/PUBLIC/grants/grant_1'&&options.method==='DELETE'&&options.token==='PUBLIC'));assert.equal(root.children.length,1);await show();assert.equal(root.children.length,1);bad=true;const before=calls.length,badButton=root.children[0].children.at(-1);await badButton.onclick();assert.equal(calls.length,before+1);assert.equal(badButton.disabled,true);assert.match(messages.at(-1),/unknown/);await show();const retained=root.children[0].children.at(-1),afterRefresh=calls.length;assert.equal(retained.disabled,true);await retained.onclick();assert.equal(calls.length,afterRefresh);
});

test('a lost access grant response is not repeated in the current page lifetime',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function grant\(\).*$/m);assert.ok(match);
 const owner={id:'PUBLIC'},state={current:owner},context={token:'PUBLIC_TOKEN',account:'PUBLIC_OWNER'},inputs={'#share-account':{value:'PUBLIC_TARGET'},'#share-role':{value:'viewer'},'#share-expiry':{value:''}},messages=[];let sent=0;
 const grant=Function('state','workspaceContext','workspaceCurrent','$','api','showShare','status','pendingGrants',`return (${match[0]})`)(state,()=>context,()=>true,q=>inputs[q],async()=>{sent++;throw Error('PUBLIC lost response');},async()=>{},m=>messages.push(m),new Set());
 await grant();await grant();assert.equal(sent,1);assert.match(messages[1],/unknown/);
});

test('access grant confirms the same account, object and selection before refreshing',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function grant\(\).*$/m);assert.ok(match);
 const owner={id:'PUBLIC'},state={current:owner},context={token:'PUBLIC_TOKEN',account:'PUBLIC_OWNER'},inputs={'#share-account':{value:'PUBLIC_TARGET'},'#share-role':{value:'viewer'},'#share-expiry':{value:''}},pending=new Set(),messages=[];let calls=0,refreshes=0;
 const result={id:'grant_'+'a'.repeat(24),objectId:'PUBLIC',principal:'PUBLIC_TARGET',role:'viewer',createdBy:'PUBLIC_OWNER'};
 const grant=Function('state','workspaceContext','workspaceCurrent','$','api','showShare','status','pendingGrants',`return (${match[0]})`)(state,()=>context,()=>true,q=>inputs[q],async()=>{calls++;return {...result,objectId:calls===1?'OTHER':'PUBLIC'};},async()=>{refreshes++;},m=>messages.push(m),pending);
 await grant();assert.equal(refreshes,0);assert.match(messages[0],/unknown/);await grant();assert.equal(calls,1);
 pending.clear();await grant();assert.equal(calls,2);assert.equal(refreshes,1);assert.equal(pending.size,0);
});
