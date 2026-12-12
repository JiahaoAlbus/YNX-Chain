import test from 'node:test';import assert from 'node:assert/strict';
import {appendPQOriginalRecoveryActions} from '../src/wallet-pq-original-recovery-ui.mjs';
function fixture(perform){
 const buttons=[],calls=[],results=[],state={locked:false,authenticating:false,account:'0x'+'11'.repeat(20),revision:1},record={account:state.account,hash:'0x'+'01'.repeat(32),kind:'pq-revocation',status:'pq-save-unconfirmed'};let refresh=0;
 const document={createElement:()=>({addEventListener(_event,fn){this.click=fn;}})},row={append:button=>buttons.push(button)};
 const api={savePQOriginal:async hash=>{calls.push(['save',hash]);return perform?.()??{ok:true,value:{account:record.account,hash,savedLocally:true,submitted:false,confirmed:false}};},reconcilePQOriginal:async hash=>{calls.push(['read',hash]);return {ok:true,value:{account:record.account,hash,savedLocally:true,submitted:false,confirmed:false}};}};
 appendPQOriginalRecoveryActions({row,record,api,getKeyState:()=>state,isCurrent:()=>true,onResult:text=>results.push(text),onRefresh:()=>{refresh++;},document});
 return {buttons,calls,results,state,record,refresh:()=>refresh};
}
test('PQ original recovery buttons require explicit separate save or readonly reconciliation clicks',async()=>{
 const f=fixture();assert.equal(f.calls.length,0);assert.equal(f.buttons.length,2);await f.buttons[0].click();assert.deepEqual(f.calls,[['save',f.record.hash]]);assert.match(f.results[0],/没有重新签名或发送/);
 await f.buttons[1].click();assert.deepEqual(f.calls,[['save',f.record.hash],['read',f.record.hash]]);assert.equal(f.refresh(),2);
});
test('PQ original recovery locked or changed-account action does not call main',async()=>{
 const f=fixture();f.state.locked=true;await f.buttons[0].click();f.state.locked=false;f.state.account='0x'+'22'.repeat(20);await f.buttons[1].click();assert.equal(f.calls.length,0);
});
test('original recovery does not enter a missing save or read provider',async()=>{
 const buttons=[],results=[],record={account:'0x'+'11'.repeat(20),hash:'0x'+'01'.repeat(32),kind:'pq-transfer',status:'pq-save-unconfirmed'},api={};
 appendPQOriginalRecoveryActions({row:{append:b=>buttons.push(b)},record,api,getKeyState:()=>({account:record.account,revision:1,locked:false}),isCurrent:()=>true,onResult:x=>results.push(x),onRefresh:()=>results.push('refresh'),document:{createElement:()=>({addEventListener(_e,fn){this.click=fn;}})}});
 for(const button of buttons){assert.equal(button.disabled,true);await button.click();}assert.deepEqual(results,[]);
 let saves=0;api.savePQOriginal=async hash=>{saves++;return{ok:true,value:{account:record.account,hash,savedLocally:true,submitted:false,confirmed:false}}};
 const fresh=[];appendPQOriginalRecoveryActions({row:{append:b=>fresh.push(b)},record,api,getKeyState:()=>({account:record.account,revision:1,locked:false}),isCurrent:()=>true,onResult:x=>results.push(x),onRefresh(){},document:{createElement:()=>({addEventListener(_e,fn){this.click=fn;}})}});
 assert.equal(fresh[0].disabled,false,'a missing provider did not create an unknown save');await fresh[0].click();assert.equal(saves,1);
});
test('PQ original recovery stale result does not display success or launch another action',async()=>{
 let release;const f=fixture(()=>new Promise(resolve=>{release=resolve;})),running=f.buttons[0].click();await f.buttons[1].click();assert.equal(f.calls.length,1);
 f.state.locked=true;f.state.revision++;release({ok:true,value:{account:f.record.account,hash:f.record.hash,savedLocally:true,submitted:false,confirmed:false}});await running;assert.equal(f.results.length,0);assert.equal(f.refresh(),0);assert.equal(f.calls.length,1);assert.equal(f.buttons[0].disabled,true);
});

const ackRecord={account:'0x'+'1'.repeat(40),hash:'0x'+'2'.repeat(64),kind:'pq-transfer',status:'pq-save-unconfirmed'};
function ackFixture(save){const calls=[],state={account:ackRecord.account,revision:1,locked:false,authenticating:false},api={async savePQOriginal(hash){calls.push('save');return save(hash)},async reconcilePQOriginal(){calls.push('read');return {ok:false}}},doc={createElement(){return{addEventListener(_e,fn){this.click=fn}}}};
 function mount(){const buttons=[];appendPQOriginalRecoveryActions({row:{append:b=>buttons.push(b)},record:ackRecord,api,getKeyState:()=>state,isCurrent:()=>true,onResult(){},onRefresh(){},document:doc});return buttons}return{mount,state,calls};}
for(const fault of ['rejected','negative','mismatch'])test(`PUBLIC ${fault} save acknowledgement requires read-only recovery after redraw`,async()=>{
 const f=ackFixture(async()=>{if(fault==='rejected')throw Error('PUBLIC');if(fault==='negative')return{ok:false};return{ok:true,value:{account:ackRecord.account,hash:'0x'+'3'.repeat(64),savedLocally:true,submitted:false,confirmed:false}}});
 let buttons=f.mount();await buttons[0].click();buttons=f.mount();assert.equal(buttons[0].disabled,true);await buttons[0].click();assert.deepEqual(f.calls,['save']);await buttons[1].click();assert.deepEqual(f.calls,['save','read']);
});
test('PUBLIC save acknowledgement arriving after security change requires read-only recovery',async()=>{
 let finish;const f=ackFixture(()=>new Promise(resolve=>finish=resolve)),buttons=f.mount(),pending=buttons[0].click();f.state.revision++;finish({ok:true,value:{account:ackRecord.account,hash:ackRecord.hash,savedLocally:true,submitted:false,confirmed:false}});await pending;
 const fresh=f.mount();assert.equal(fresh[0].disabled,true);await fresh[0].click();assert.deepEqual(f.calls,['save']);await fresh[1].click();assert.deepEqual(f.calls,['save','read']);
});
