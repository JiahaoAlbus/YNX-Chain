import {labReviewCopy} from "../i18n/labReviewCopy";
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {evmAddressFromYNX,ynxAddressFromEVM} from '@ynx-chain/wallet-auth';
import {WalletOperationLifecycle} from '../security/operationLifecycle';
import {LabObservations} from '../chain/isolatedAccount';
import {admitIsolatedLab,phoneLabNotice} from '../chain/isolatedLabAdmission';
import {IsolatedTransferPreview} from './isolatedTransferPreview';
import {reviewLocalDraft} from './localDraft';

const a=ynxAddressFromEVM('0x'+'11'.repeat(20)),b=ynxAddressFromEVM('0x'+'22'.repeat(20));
const source=readFileSync(new URL('../../App.tsx',import.meta.url),'utf8');
const component=source.slice(source.indexOf('function IsolatedDraftObservation('),source.indexOf('function OfflineDraftModal('));
const code=ts.transpileModule(component,{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
function wire(){return{pins:'a'.repeat(64)+'b'.repeat(64)+'c'.repeat(64),value:{owner:evmAddressFromYNX(a),balance:'9',nonce:'0',identity:{
  version:'ynx-pq-wallet-identity-v1',source:'configured-abci-bootstrap',recordsView:'committed',hashAlgorithm:'sha256',
  nativeChainId:'6423',nativeGenesisHash:'a'.repeat(64),cometChainId:'ynx_6423-1',cometGenesisSHA256:'b'.repeat(64),migrationStateHash:'c'.repeat(64),
  migrationHeight:'1',initialHeight:'2',currentStateHeight:'7',currentStateAppHash:'d'.repeat(64)}}}}
function fixture(locale='en',phone=false){
  const life=new WalletOperationLifecycle();life.setAccount(a);
  const unlock=life.scope().begin({requireUnlocked:false});life.unlock(unlock);unlock.finish();
  const scope=life.scope();let calls=0,cursor=0;
  let finish!:(value:unknown)=>void,fail!:(error:Error)=>void;
  const bridge={transport:phone?'tlsPhoneLab':'tlsLab',buildType:phone?'deviceLab':'custodyLab',observe:()=>{calls++;return new Promise((resolve,reject)=>{finish=resolve;fail=reject})}};
  const slots:any[]=[],effects:Array<()=>void>=[],timers=new Set<()=>void>();
  const props={account:a,draft:reviewLocalDraft(a,b,'5') as ReturnType<typeof reviewLocalDraft>|null,locale};
  const same=(x:unknown[]|undefined,y:unknown[])=>x&&x.length===y.length&&x.every((v,i)=>Object.is(v,y[i]));
  const hooks={
    useMemo(fn:()=>unknown,deps:unknown[]){const n=cursor++,s=slots[n];if(!s||!same(s.deps,deps))slots[n]={value:fn(),deps};return slots[n].value},
    useState(value:unknown){const n=cursor++;if(!slots[n])slots[n]={value};return[slots[n].value,(v:unknown)=>{slots[n].value=v}]},
    useRef(value:unknown){const n=cursor++;return slots[n]??(slots[n]={current:value})},
    useEffect(fn:()=>unknown,deps:unknown[]){const n=cursor++,s=slots[n];if(!s||!same(s.deps,deps))effects.push(()=>{s?.cleanup?.();slots[n]={deps,cleanup:fn()}})},
  };
  const context={...hooks,labReviewCopy,useWalletOperations:()=>life,useOperationScope:()=>scope,IsolatedTransferPreview,observations:new LabObservations(),
    NativeModules:{YNXIsolatedLedger:bridge},isolatedLab:true,phoneLabNotice,
    readIsolatedLabMode:()=>admitIsolatedLab({platform:'android',applicationId:'com.ynxweb4.wallet',versionName:phone?'1.0.79-testnet-preview-device-lab':'1.0.78-testnet-preview-custody-lab',versionCode:phone?'85':'84',buildType:bridge.buildType,transport:bridge.transport}),
    AppState:{currentState:'active'},View:'View',Text:'Text',ReviewRow:'ReviewRow',SecondaryButton:'button',styles:{},
    React:{createElement:(type:unknown,props:unknown,...children:unknown[])=>({type,props,children})},
    setTimeout:(fn:()=>void)=>{timers.add(fn);return fn},clearTimeout:(fn:()=>void)=>timers.delete(fn)};
  const fn=new Function(...Object.keys(context),code+'\nreturn IsolatedDraftObservation;')(...Object.values(context));
  const render=()=>{cursor=0;const tree=fn(props);for(const run of effects.splice(0))run();return tree};
  const flatten=(node:any):any[]=>!node||typeof node!=='object'?[]:[node,...(node.children??[]).flat(Infinity).flatMap(flatten)];
  const button=(tree:any)=>{const found=flatten(tree).find(x=>x.type==='button');assert.ok(found);return found.props};
  return{props,bridge,life,render,button,complete(){finish(wire())},reject(){fail(Error('LAB_TLS'))},get calls(){return calls},
    expire(){for(const timer of [...timers])timer()},unmount(){for(const slot of slots)slot?.cleanup?.()}};
}

test('actual button is single-flight, displays the isolated estimate and replaces failed refresh with unavailable',async()=>{
  const f=fixture(),first=f.button(f.render());
  const pending=first.onPress();const duplicate=first.onPress();await duplicate;
  assert.equal(f.calls,1);assert.equal(f.button(f.render()).disabled,true);
  f.complete();await pending;let tree=f.render(),text=JSON.stringify(tree);
  assert.match(text,/9 YNXT/);assert.match(text,/0 \/ 1/);assert.match(text,/Sending off/);assert.match(text,/Not approval or final confirmation/);
  const retry=f.button(tree).onPress();assert.doesNotMatch(JSON.stringify(f.render()),/9 YNXT/);
  f.reject();await retry;tree=f.render();text=JSON.stringify(tree);
  assert.match(text,/Could not check/);assert.doesNotMatch(text,/9 YNXT|"value":"0/);
  assert.equal(f.button(tree).disabled,false);
  const fresh=f.button(tree).onPress();f.complete();await fresh;assert.match(JSON.stringify(f.render()),/9 YNXT/);
  f.unmount();
});
test('actual callback retires with the draft, keeps the native read single-flight and rejects old callback reuse',async()=>{
  const f=fixture(),old=f.button(f.render());const active=old.onPress();
  f.props.draft=reviewLocalDraft(a,b,'8');let tree=f.render();
  await old.onPress();assert.equal(f.calls,1);assert.equal(f.button(tree).disabled,true);
  f.complete();await active;tree=f.render();assert.doesNotMatch(JSON.stringify(tree),/9 YNXT|Observed nonce/);
  const fresh=f.button(tree).onPress();assert.equal(f.calls,2);f.complete();await fresh;
  assert.match(JSON.stringify(f.render()),/Observed balance/);f.unmount();
});
test('real UI removes expired observations; refresh is explicit and bilingual',async()=>{
  const f=fixture('zh');let tree=f.render();assert.equal(f.button(tree).label,'核对余额');
  const active=f.button(tree).onPress();f.complete();await active;f.render();f.expire();tree=f.render();
  assert.match(JSON.stringify(tree),/估算已过期/);assert.doesNotMatch(JSON.stringify(tree),/9 YNXT/);assert.equal(f.calls,1);f.unmount();
});
test('lock, account replacement, missing draft, changed transport and unmount discard late actual UI reads',async()=>{
  for(const action of ['lock','account','draft','transport','unmount']){
    const f=fixture(),pending=f.button(f.render()).onPress();
    if(action==='lock')f.life.lock();else if(action==='account'){f.life.setAccount(b);f.props.account=b}
    else if(action==='draft')f.props.draft=null;else if(action==='transport')f.bridge.transport='tlsUnavailable';else f.unmount();
    f.render();f.complete();await pending;
    assert.doesNotMatch(JSON.stringify(f.render()),/9 YNXT|"value":"0 \/ 1"/,action);f.unmount();
  }
});
test('production draft hosts only the independent read-only component; no approval or registered network relaxation',()=>{
  const draft=source.slice(source.indexOf('function OfflineDraftModal('),source.indexOf('function NativeReceiveModal('));
  assert.match(draft,/<IsolatedDraftObservation account=\{account.account\} draft=\{review\}/);
  assert.match(source,/const registeredNetwork=\(\)=>custodyPreview&&!isolatedLab/);
  assert.doesNotMatch(component,/reviewSelectedTransfer|signOnce|submit|authorize|repository|fetch\(/);
});
test('already displayed data is fenced during the very first account-change or lock render, before effects clear state',async()=>{
  for(const action of ['account','lock','draft']){
    const f=fixture(),pending=f.button(f.render()).onPress();f.complete();await pending;
    assert.match(JSON.stringify(f.render()),/9 YNXT/);
    if(action==='account'){f.life.setAccount(b);f.props.account=b}else if(action==='lock')f.life.lock();else f.props.draft=reviewLocalDraft(a,b,'8');
    assert.doesNotMatch(JSON.stringify(f.render()),/9 YNXT/,action);f.unmount();
  }
});

test('Current deviceLab preview is lazy, read-only, local-network only and refuses a changed phone transport',async()=>{
  const f=fixture('zh',true);let tree=f.render();assert.equal(f.calls,0);assert.match(JSON.stringify(tree),/指定局域网/);
  const read=f.button(tree).onPress();assert.equal(f.calls,1);f.complete();await read;assert.match(JSON.stringify(f.render()),/9 YNXT/);
  const pending=f.button(f.render()).onPress();f.bridge.transport='tlsLab';assert.equal(f.render(),null);f.complete();await pending;
  f.bridge.transport='tlsPhoneLab';tree=f.render();assert.doesNotMatch(JSON.stringify(tree),/9 YNXT/);f.unmount();
});
