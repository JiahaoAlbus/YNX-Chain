import test from 'node:test';
import assert from 'node:assert/strict';
import {createPQBackupUI} from '../src/pq-backup-ui.mjs';
class Element{children=[];listeners={};open=false;value='';disabled=false;append(...nodes){this.children.push(...nodes);}setAttribute(){}addEventListener(type,fn){this.listeners[type]=fn;}showModal(){this.open=true;}close(){this.open=false;this.listeners.close?.();}click(){return this.listeners.click?.();}}
function fixture(){
 const root=new Element(),document={querySelector:()=>root,createElement:()=>new Element()};let state={account:'TEST-account',revision:1,locked:false,authenticating:false},exports=0,verifications=0;
 const base={account:'TEST-account',registered:false,signed:false,broadcast:false,walletChanged:false,verified:true};
 const api={exportPQBackup:async()=>{exports++;return {ok:true,value:{...base,saved:true,credential:'A'.repeat(43)}};},verifyPQBackup:async()=>{verifications++;return {ok:true,value:{...base,saved:false,credential:'B'.repeat(43)}};}};
 const ui=createPQBackupUI({api,getKeyState:()=>state,document});ui.render();const [heading,help,save,verify,result,dialog]=root.children[0].children,[notice,secret,show,confirm,close]=dialog.children;
 return {ui,api,save,verify,result,dialog,secret,show,confirm,close,lock(){state={...state,revision:2,locked:true};ui.invalidate();},counts:()=>({exports,verifications})};
}
test('PQ backup requires explicit confirmation and reveals masked separate credential only after verified file',async()=>{
 const f=fixture();f.save.click();assert.equal(f.dialog.open,true);assert.equal(f.counts().exports,0);assert.equal(f.secret.value,'');await f.confirm.click();
 assert.equal(f.counts().exports,1);assert.equal(f.secret.value,'A'.repeat(43));assert.equal(f.secret.type,'password');f.show.click();assert.equal(f.secret.type,'text');f.close.click();assert.equal(f.secret.value,'');
});
test('PQ verify is read-only API and security invalidation clears credential and stale modal',async()=>{
 const f=fixture();f.verify.click();await f.confirm.click();assert.deepEqual(f.counts(),{exports:0,verifications:1});f.lock();assert.equal(f.secret.value,'');assert.equal(f.dialog.open,false);assert.equal(f.save.disabled,true);
});
test('PQ late credential after lock is not put in the DOM',async()=>{
 const f=fixture();let resolve;f.api.exportPQBackup=()=>new Promise(r=>resolve=r);f.save.click();const pending=f.confirm.click();f.lock();resolve({ok:true,value:{saved:true,verified:true,walletChanged:false,credential:'C'.repeat(43)}});await pending;assert.equal(f.secret.value,'');assert.equal(f.dialog.open,false);
});
test('PQ backup refuses contradictory original-account or action receipts before showing credential',async()=>{
 const base={account:'TEST-account',registered:false,signed:false,broadcast:false,walletChanged:false,verified:true,saved:true,credential:'A'.repeat(43)};
 for(const change of [{account:'OTHER-account'},{saved:false},{registered:true},{signed:true},{broadcast:true},{registered:undefined},{signed:undefined},{broadcast:undefined}]){
  const f=fixture();f.api.exportPQBackup=async()=>({ok:true,value:{...base,...change}});f.save.click();await f.confirm.click();assert.equal(f.secret.value,'');assert.equal(f.dialog.open,false);assert.match(f.result.textContent,/unconfirmed/i);
 }
 const f=fixture();f.api.verifyPQBackup=async()=>({ok:true,value:{...base,saved:true}});f.verify.click();await f.confirm.click();assert.equal(f.secret.value,'');assert.equal(f.dialog.open,false);assert.match(f.result.textContent,/unconfirmed/i);
});
test('PQ backup cancelled file dialog stays cancelled without exposing a credential',async()=>{
 const f=fixture();f.api.exportPQBackup=async()=>({ok:true,value:{saved:false,verified:false,walletChanged:false}});f.save.click();await f.confirm.click();assert.equal(f.secret.value,'');assert.equal(f.dialog.open,false);assert.match(f.result.textContent,/Cancelled/);
});
test('PQ backup UI accepts the actual action producer only after exact readback and key cleanup',async()=>{
 const {createPQBackupActions}=await import('../src/pq-backup-actions.mjs'),f=fixture(),binding={owner:'TEST-account'},wire=Uint8Array.of(1,2,3),handle={},guard={assert(){}},state={account:'TEST-account',revision:1,locked:false,authenticating:false};let restores=0,retirements=0;
 const actions=createPQBackupActions({lifecycle:{status:()=>state,run:fn=>fn(guard)},vault:{readPQProposalBinding:async()=>binding,withPQBackup:async(_network,fn)=>fn({wire,credential:'A'.repeat(43),binding},guard)},sdk:{assertPQPublicBindingMatches:(a,b)=>assert.equal(a,b),restorePQWalletKeyHandle:async()=>{restores++;return handle},readPQWalletKeyPublic:()=>binding,destroyPQWalletKeyHandle:value=>{assert.equal(value,handle);retirements++;return true}},networkId:'PUBLIC-network',files:{write:async()=>{},read:async()=>new Uint8Array(wire)},chooseExportFile:async()=>'/PUBLIC-only',chooseVerifyFile:async()=>null});
 f.api.exportPQBackup=async()=>({ok:true,value:await actions.export()});f.save.click();await f.confirm.click();assert.equal(restores,1);assert.equal(retirements,1);assert.equal(f.secret.value,'A'.repeat(43));f.close.click();assert.equal(f.secret.value,'');
});
