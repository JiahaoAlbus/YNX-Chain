import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('an unknown original share is displayed as unknown without rendering or requesting access',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function checkSharedIntent\(\).*$/m);assert.ok(match);
 const state={token:'PUBLIC',account:'PUBLIC_ACCOUNT',epoch:1,view:'files',parentId:'',current:null},location={search:'?share=PUBLIC_TOKEN'},messages=[];let replacements=0,requests=0;
 const root={replaceChildren(){replacements++},append(){throw Error('unexpected share card')}},elements=new Map([['#files',root],['#empty',{hidden:false}],['#view-title',{textContent:''}],['#view-subtitle',{textContent:''}],['#search',{value:''}]]);
 const context=()=>({token:state.token,account:state.account,epoch:state.epoch}),current=x=>x.token===state.token&&x.account===state.account&&x.epoch===state.epoch;
 const fetch=async()=>({ok:false,status:503,json:async()=>({error:'Share link status unavailable; original commit outcome UNKNOWN',outcome:'UNKNOWN'})});
 const make=Function('state','location','URLSearchParams','fetch','$','document','window','apiBase','api','signIn','status','workspaceContext','workspaceCurrent',`let sharedIntentGeneration=0,workspaceLoadGeneration=1;const pendingSharedAccessRequests=new Map();return (${match[0]});`);
 const run=make(state,location,URLSearchParams,fetch,q=>elements.get(q),{}, {open(){throw Error('unexpected preview')}},'/api/v1',async()=>{requests++},()=>{},m=>messages.push(m),context,current);
 await run();assert.equal(replacements,0);assert.equal(requests,0);assert.match(messages.at(-1),/UNKNOWN/);
});

test('shared intent cannot overwrite a newer workspace',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function checkSharedIntent\(\).*$/m);assert.ok(match);
 for(const mode of ['account','view','selection','location','error','current']){
  const state={token:'PUBLIC_A',account:'ACCOUNT_A',epoch:1,view:'files',parentId:'',current:null},location={search:'?share=PUBLIC_TOKEN'},messages=[];let release,entered,generation=1,replacements=0;
  const waiting=new Promise(resolve=>{release=resolve}),started=new Promise(resolve=>{entered=resolve}),root={replaceChildren(){replacements++},append(){}};
  const elements=new Map([['#files',root],['#empty',{hidden:false}],['#view-title',{textContent:''}],['#view-subtitle',{textContent:''}],['#search',{value:''}]]),get=q=>elements.get(q);
  const document={createElement:()=>({append(){},textContent:'',className:''})},fetch=async()=>{entered();await waiting;if(mode==='error')throw Error('PUBLIC old response');return {ok:true,json:async()=>({id:'obj_PUBLIC',name:'PUBLIC',kind:'file',version:1})}};
  const context=()=>({token:state.token,account:state.account,epoch:state.epoch}),current=x=>x.token===state.token&&x.account===state.account&&x.epoch===state.epoch;
  const make=Function('state','location','URLSearchParams','fetch','$','document','window','apiBase','api','signIn','status','workspaceContext','workspaceCurrent',`let sharedIntentGeneration=0,workspaceLoadGeneration=1;const pendingSharedAccessRequests=new Map();return {run:(${match[0]}),setGeneration:v=>workspaceLoadGeneration=v};`);
  const app=make(state,location,URLSearchParams,fetch,get,document,{open(){}},'/api/v1',async()=>{},()=>{},m=>messages.push(m),context,current);
  const task=app.run();await started;if(mode==='account'||mode==='error')Object.assign(state,{token:'PUBLIC_B',account:'ACCOUNT_B',epoch:2});if(mode==='view'){state.view='trash';app.setGeneration(++generation)}if(mode==='selection')state.current={id:'OTHER'};if(mode==='location')location.search='?share=OTHER';release();await task;
  if(mode==='current')assert.equal(replacements,1);else{assert.equal(replacements,0,mode);assert.equal(messages.length,0,mode)}
 }
});

test('shared access cannot enter a legacy request without a durable original holder',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function checkSharedIntent\(\).*$/m);assert.ok(match);
 const state={token:'PUBLIC_TOKEN',account:'ACCOUNT_A',epoch:1,view:'files',parentId:'',current:null},location={search:'?share=PUBLIC_TOKEN'},elements=new Map();let writes=0;
 const root={children:[],replaceChildren(){this.children=[]},append(...items){this.children.push(...items)}};elements.set('#files',root);elements.set('#empty',{hidden:false});elements.set('#view-title',{textContent:''});elements.set('#view-subtitle',{textContent:''});elements.set('#search',{value:''});
 const document={createElement:()=>({children:[],append(...x){this.children.push(...x)},textContent:'',disabled:false})},context=()=>({token:state.token,account:state.account,epoch:state.epoch}),current=x=>x.token===state.token&&x.account===state.account&&x.epoch===state.epoch;
 const fetch=async()=>({ok:true,json:async()=>({id:'obj_PUBLIC',name:'PUBLIC',kind:'file',version:1})});
 const make=Function('state','location','URLSearchParams','fetch','$','document','window','apiBase','api','signIn','status','workspaceContext','workspaceCurrent',`let sharedIntentGeneration=0,workspaceLoadGeneration=1;return (${match[0]});`);
 const run=make(state,location,URLSearchParams,fetch,q=>elements.get(q),document,{open(){}},'/api/v1',async()=>{writes++},()=>{},()=>{},context,current);
 await run();const button=root.children[0].children[3];assert.equal(button.disabled,true);assert.match(button.textContent,/unavailable/i);assert.match(button.title,/owner/i);assert.equal(button.onclick,undefined);assert.equal(writes,0);
});
