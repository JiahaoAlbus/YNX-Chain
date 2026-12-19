import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {ynxAddressFromEVM,evmAddressFromYNX} from '@ynx-chain/wallet-auth';
import {WalletOperationLifecycle} from '../security/operationLifecycle';
import {ModalActionGate} from './modalActionGate';
import {readSavedNativeTransferDetails,savedNativeTransferCopy,savedNativeTransferPhase} from './savedNativeTransferDetails';
import {walletAppFlowCopy} from '../i18n/appFlowCopy';
import {walletDashboardCopy} from '../i18n/dashboardCopy';
const source=readFileSync(new URL('../../App.tsx',import.meta.url),'utf8');
const hooks=['useOperationScope','useModalActionGate'].map(name=>source.match(new RegExp(`function ${name}\\([^\\n]+`))![0]).join('\n');
const body=source.slice(source.indexOf('function NativeTransferHistoryModal('),source.indexOf('function WalletPayHistoryModal('));
const code=ts.transpileModule(hooks+'\n'+body+'\nreturn NativeTransferHistoryModal;',{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
const account=ynxAddressFromEVM('0x'+'11'.repeat(20)),other=ynxAddressFromEVM('0x'+'22'.repeat(20)),to=ynxAddressFromEVM('0x'+'ff'.repeat(20));
const hash='0x'+'a'.repeat(64),origin='https://rpc.ynxweb4.com';
const record={account,hash,origin,phase:'unknown',transaction:{from:evmAddressFromYNX(account),to:evmAddressFromYNX(to),amount:25,fee:1,nonce:7},createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-02T00:00:00.000Z',payload:'PUBLIC_TEST_PAYLOAD_NOT_FOR_UI'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(options:{life?:WalletOperationLifecycle;historyFails?:boolean;now?:()=>number}={}){
  const life=options.life??new WalletOperationLifecycle(options.now);
  if(!options.life){life.setAccount(account);const open=life.scope().begin({requireUnlocked:false});life.unlock(open);open.finish()}
  const slots:any[]=[],effects:Array<()=>void>=[];let cursor=0,reads=0,closed=0,live=true,lateSets=0;
  let complete!:(value:unknown)=>void,reject!:(error:Error)=>void;
  const same=(a:unknown[]|undefined,b:unknown[])=>a&&a.length===b.length&&a.every((v,i)=>Object.is(v,b[i]));
  const hooks={
    useMemo(fn:()=>unknown,deps:unknown[]){const n=cursor++,s=slots[n];if(!s||!same(s.deps,deps))slots[n]={value:fn(),deps};return slots[n].value},
    useState(value:unknown){const n=cursor++;if(!slots[n])slots[n]={value};return[slots[n].value,(v:unknown)=>{if(!live)lateSets++;slots[n].value=typeof v==='function'?(v as Function)(slots[n].value):v}]},
    useRef(value:unknown){const n=cursor++;return slots[n]??(slots[n]={current:value})},
    useEffect(fn:()=>unknown,deps:unknown[]){const n=cursor++,s=slots[n];if(!s||!same(s.deps,deps))effects.push(()=>{s?.cleanup?.();slots[n]={deps,cleanup:fn()}})},
  };
  const locale={},props={account:{account,label:'Public fixture'},close:()=>{closed++}};
  const context={...hooks,useWalletOperations:()=>life,useContext:()=> 'en',WalletLocaleContext:locale,ModalActionGate,
    readSavedNativeTransferDetails,savedNativeTransferCopy,savedNativeTransferPhase,walletAppFlowCopy,walletDashboardCopy,offlineQA:true,
    nativeOutbox:{read:async()=>record,history:async()=>{if(options.historyFails)throw Error('history unavailable');return{records:[],nextCursor:null}},
      readOriginal:(a:string,h:string)=>{assert.equal(a,account);assert.equal(h,hash);reads++;return new Promise((a,b)=>{complete=a;reject=b})}},
    AppState:{currentState:'active'},Modal:'Modal',Sheet:'Sheet',View:'View',Text:'Text',ReviewRow:'row',InfoCard:'InfoCard',Button:'button',SecondaryButton:'button',
    styles:{},MODAL_ANIMATION:'none',formatDateTime:(_locale:string,v:unknown)=>String(v),React:{createElement:(type:unknown,props:unknown,...children:unknown[])=>({type,props,children})}};
  const fn=new Function(...Object.keys(context),code)(...Object.values(context));
  const render=()=>{cursor=0;const tree=fn(props);for(const effect of effects.splice(0))effect();return tree};
  const nodes=(tree:any):any[]=>!tree||typeof tree!=='object'?[]:[tree,...(tree.children??[]).flat(Infinity).flatMap(nodes)];
  const button=(tree:any,label='View saved original')=>{const found=nodes(tree).find(n=>n.type==='button'&&n.props.label===label);assert.ok(found,label);return found.props};
  const dismiss=(tree:any)=>nodes(tree).find(n=>n.type==='Sheet')!.props.close();
  return{life,render,button,dismiss,complete:(value:unknown=record)=>complete(value),reject:()=>reject(Error('unreadable original')),get reads(){return reads},get closed(){return closed},get lateSets(){return lateSets},unmount(){live=false;for(const slot of slots)slot?.cleanup?.()}};
}
test('real history card opens exact original details once; original signature payload never enters UI',async()=>{
  const f=fixture();f.render();await flush();let tree=f.render();const open=f.button(tree);assert.equal(f.reads,0);open.onPress();open.onPress();assert.equal(f.reads,1);
  f.complete();await flush();tree=f.render();const text=JSON.stringify(tree);
  assert.match(text,/25 \/ 1 YNXT/);assert.ok(text.includes(to));assert.match(text,/Submission outcome unknown/);assert.match(text,/not a chain result/);
  assert.doesNotMatch(text,/PUBLIC_TEST_PAYLOAD|signature.*[rs]/);f.unmount();
});
test('history index failure does not block this original read; a failed detail refresh keeps the hash and UNKNOWN protected',async()=>{
  const f=fixture({historyFails:true});f.render();await flush();let tree=f.render();f.button(tree).onPress();f.complete();await flush();tree=f.render();assert.match(JSON.stringify(tree),/25 \/ 1 YNXT/);
  f.button(tree).onPress();f.reject();await flush();const text=JSON.stringify(f.render());assert.match(text,/Could not read this same original/);assert.ok(text.includes(hash));assert.doesNotMatch(text,/25 \/ 1 YNXT/);f.unmount();
});
test('lock, A-B-A and account change reject late details and old same-owner callbacks',async()=>{
  for(const action of ['lock','ABA','account']){
    const f=fixture();f.render();await flush();const old=f.button(f.render());old.onPress();
    if(action==='lock')f.life.lock();else if(action==='ABA'){f.life.setAccount(other);f.life.setAccount(account)}else f.life.setAccount(other);
    f.complete();await flush();assert.doesNotMatch(JSON.stringify(f.render()),/25 \/ 1 YNXT/);old.onPress();assert.equal(f.reads,1);f.unmount();
  }
});
test('closing and reentering the same account cannot let the old read publish into either view',async()=>{
  const old=fixture();old.render();await flush();const tree=old.render(),callback=old.button(tree);callback.onPress();old.dismiss(tree);old.unmount();
  const fresh=fixture({life:old.life});fresh.render();await flush();fresh.button(fresh.render()).onPress();
  callback.onPress();assert.equal(old.reads,1);old.complete();await flush();assert.equal(old.lateSets,0);assert.doesNotMatch(JSON.stringify(fresh.render()),/25 \/ 1 YNXT/);
  fresh.complete();await flush();assert.match(JSON.stringify(fresh.render()),/25 \/ 1 YNXT/);fresh.unmount();
});

test('an expired read displays unknown and releases its gate for a fresh explicit read without altering the reference',async()=>{
  let now=1000;const f=fixture({now:()=>now});f.render();await flush();f.button(f.render()).onPress();now+=120000;f.complete();await flush();
  const view=JSON.stringify(f.render());assert.match(view,/Could not read this same original/);assert.ok(view.includes(hash));assert.doesNotMatch(view,/25 \/ 1 YNXT/);
  f.button(f.render()).onPress();assert.equal(f.reads,2);f.complete();await flush();assert.match(JSON.stringify(f.render()),/25 \/ 1 YNXT/);f.unmount();
});
