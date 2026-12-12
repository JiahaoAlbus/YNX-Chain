import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('file export belongs to the captured workspace until download',async()=>{
 const source=await readFile(new URL('../web/app.js',import.meta.url),'utf8'),match=source.match(/^async function exportData\(\).*$/m);assert.ok(match);
 for(const mode of ['account-switch','same-account-new-session','logout','stale-error','switch-during-object-url','current']){
  const state={token:'PUBLIC_TOKEN_A',account:'PUBLIC_ACCOUNT_A',epoch:1},messages=[],clicks=[],urls=[],revoked=[];let resolve,reject,entered;
  const pending=new Promise((yes,no)=>{resolve=yes;reject=no}),started=new Promise(yes=>{entered=yes});
  const api=async(path,options)=>{assert.equal(path,'/export');entered(options);return pending;};
  const workspaceContext=()=>({...state}),workspaceCurrent=context=>state.token===context.token&&state.account===context.account&&state.epoch===context.epoch;
  const URL={createObjectURL:blob=>{urls.push(blob);if(mode==='switch-during-object-url')Object.assign(state,{token:'PUBLIC_TOKEN_B',account:'PUBLIC_ACCOUNT_B',epoch:2});return 'blob:PUBLIC'},revokeObjectURL:url=>revoked.push(url)},document={createElement:()=>({click(){clicks.push(this.href)}})};
  const run=Function('state','signIn','status','api','URL','document','setTimeout','workspaceContext','workspaceCurrent',`return (${match[0]})`)(state,()=>{},m=>messages.push(m),api,URL,document,()=>{},workspaceContext,workspaceCurrent);
  const result=run(),options=await started;if(mode==='account-switch')Object.assign(state,{token:'PUBLIC_TOKEN_B',account:'PUBLIC_ACCOUNT_B',epoch:2});if(mode==='same-account-new-session')state.epoch=2;if(mode==='logout')Object.assign(state,{token:'',account:'',epoch:2});if(mode==='stale-error')Object.assign(state,{token:'PUBLIC_TOKEN_B',account:'PUBLIC_ACCOUNT_B',epoch:2});
  if(mode==='stale-error')reject(Error('PUBLIC OLD ERROR'));else resolve({body:'PUBLIC_OLD_EXPORT'});await result;
  if(mode==='current'){assert.equal(options.token,'PUBLIC_TOKEN_A');assert.equal(clicks.length,1);assert.equal(urls.length,1);assert.match(messages.at(-1),/download started/)}else{assert.equal(clicks.length,0,mode);assert.equal(urls.length,mode==='switch-during-object-url'?1:0,mode);assert.equal(revoked.length,mode==='switch-during-object-url'?1:0,mode);assert.equal(messages.some(m=>/download started|OLD ERROR/.test(m)),false,mode)}
 }
});
