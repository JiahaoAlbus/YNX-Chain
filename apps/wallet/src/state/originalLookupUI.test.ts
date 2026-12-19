import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {ynxAddressFromEVM,evmAddressFromYNX} from '@ynx-chain/wallet-auth';
import {WalletOperationLifecycle} from '../security/operationLifecycle';
import {originalQueryNotice,originalQueryNoticeCopy} from './accountRecordPresentation';
const source=readFileSync(new URL('../../App.tsx',import.meta.url),'utf8');
const body=source.slice(source.indexOf('function OriginalLookup('),source.indexOf('function NativeCustodyStatus('));
const code=ts.transpileModule(body,{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
const a=ynxAddressFromEVM('0x'+'11'.repeat(20)),b=ynxAddressFromEVM('0x'+'22'.repeat(20));
const original={networkId:'0x'+'1'.repeat(64),requestDigest:'0x'+'2'.repeat(64),transactionHash:'0x'+'3'.repeat(64),operationDigest:'0x'+'4'.repeat(64),retainedSignature:true,submissionEntered:true,localResponse:false,consensusFinality:false,canRetry:false};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({issuer='missing',locale='zh-Hans',inspectFails=false,inspectionHeld=false}={}){
  const life=new WalletOperationLifecycle();life.setAccount(a);const unlock=life.scope().begin({requireUnlocked:false});life.unlock(unlock);unlock.finish();
  const scope=life.scope(),slots:any[]=[],effects:Array<()=>void>=[];let cursor=0,queries=0,inspections=0,live=true,lateSets=0;
  let complete!:(value:any)=>void,reject!:(error:Error)=>void,finishInspection!:(value:any)=>void;
  const props={account:a,locale},remotes:any[]=[];
  const same=(a:unknown[]|undefined,b:unknown[])=>a&&a.length===b.length&&a.every((v,i)=>Object.is(v,b[i]));
  const hooks={
    useState(value:unknown){const n=cursor++;if(!slots[n])slots[n]={value};return[slots[n].value,(v:unknown)=>{if(!live)lateSets++;slots[n].value=v}]},
    useRef(value:unknown){const n=cursor++;return slots[n]??(slots[n]={current:value})},
    useEffect(fn:()=>unknown,deps:unknown[]){const n=cursor++,s=slots[n];if(!s||!same(s.deps,deps))effects.push(()=>{s?.cleanup?.();slots[n]={deps,cleanup:fn()}})},
  };
  const context={...hooks,useWalletOperations:()=>life,useOperationScope:()=>scope,evmAddressFromYNX,originalQueryNotice,originalQueryNoticeCopy,isolatedLab:true,
    NativeModules:{YNXApprovalInspection:{inspectDevice:async()=>{inspections++;if(inspectFails)throw Error('private native cause');if(inspectionHeld)return new Promise(resolve=>{finishInspection=resolve});return{issuer,enrollmentRecords:'not-observed'}}}},
    querySelectedOriginal:(account:string,guard:()=>void,remote:unknown)=>{assert.equal(account,evmAddressFromYNX(a));guard();queries++;remotes.push(remote);return new Promise((a,b)=>{complete=a;reject=b}).then(value=>{guard();return value})},
    AppState:{currentState:'active'},View:'View',Text:'Text',ReviewRow:'row',SecondaryButton:'button',styles:{},React:{createElement:(type:unknown,props:unknown,...children:unknown[])=>({type,props,children})}};
  const fn=new Function(...Object.keys(context),code+'\nreturn OriginalLookup;')(...Object.values(context));
  const render=()=>{cursor=0;const tree=fn(props);for(const run of effects.splice(0))run();return tree};
  const nodes=(tree:any):any[]=>!tree||typeof tree!=='object'?[]:[tree,...(tree.children??[]).flat(Infinity).flatMap(nodes)];
  const button=(tree:any,remote=false)=>{const list=nodes(tree).filter(n=>n.type==='button');const chosen=list[remote?1:0];assert.ok(chosen);return chosen.props};
  return{life,props,render,button,remotes,complete:(value:unknown=original)=>complete(value),reject:()=>reject(Error('PQ_ORIGINAL_UNCONFIRMED')),finishInspection:()=>finishInspection({issuer}),get queries(){return queries},get inspections(){return inspections},get lateSets(){return lateSets},unmount(){live=false;scope.cancel();for(const slot of slots)slot?.cleanup?.()}};
}
test('first unavailable native query explains build configuration without inventing enrollment or transaction outcome',async()=>{
  const f=fixture();const old=f.button(f.render());assert.equal(f.queries,0);assert.equal(f.inspections,0);old.onPress();old.onPress();assert.equal(f.queries,1);
  f.reject();await flush();const text=JSON.stringify(f.render());assert.equal(f.inspections,1);assert.match(text,/当前包未包含设备登记验证配置/);assert.match(text,/本机保存记录仍可查看/);assert.match(text,/如已有原操作/);
  assert.doesNotMatch(text,/结果未知，请核对原设备|已尝试提交|设备未登记|当前未登记|private native/);f.unmount();
});
test('missing/failed passive inspection falls back to query unavailable and never renders untrusted causes',async()=>{
  for(const opts of [{issuer:'present',locale:'en'},{inspectFails:true,locale:'en'}]){
    const f=fixture(opts);f.button(f.render()).onPress();f.reject();await flush();const text=JSON.stringify(f.render());assert.match(text,/lookup is unavailable/);assert.match(text,/If an original operation exists/);assert.doesNotMatch(text,/private native cause|No original operations|No enrollment/);f.unmount();
  }
});
test('a returned original retains its real unknown state on same-record network query failure, without passive relabelling',async()=>{
  const f=fixture();f.button(f.render()).onPress();f.complete();await flush();let tree=f.render();assert.match(JSON.stringify(tree),/已尝试提交，链上结果未知/);
  const remote=f.button(tree,true);remote.onPress();assert.equal(f.queries,2);assert.deepEqual(f.remotes[1].prior,original);f.reject();await flush();tree=f.render();
  assert.match(JSON.stringify(tree),/暂时无法核对同一笔交易/);assert.ok(JSON.stringify(tree).includes(original.transactionHash));assert.equal(f.inspections,0);
  remote.onPress();assert.equal(f.queries,2);f.unmount();
});
test('account A-B-A, lock and unmount retire original callbacks and late first-query notices',async()=>{
  for(const action of ['ABA','lock','unmount']){
    const f=fixture(),old=f.button(f.render());old.onPress();
    if(action==='ABA'){f.life.setAccount(b);f.life.setAccount(a)}else if(action==='lock')f.life.lock();else f.unmount();
    f.reject();await flush();old.onPress();assert.equal(f.queries,1);assert.equal(f.inspections,0);if(action!=='unmount')assert.doesNotMatch(JSON.stringify(f.render()),/暂不可用|已尝试提交/);else assert.equal(f.lateSets,0);f.unmount();
  }
});
test('passive inspection completing after lock or view disposal cannot publish a configuration notice',async()=>{
  for(const close of [false,true]){
    const f=fixture({inspectionHeld:true});f.button(f.render()).onPress();f.reject();await flush();assert.equal(f.inspections,1);
    if(close)f.unmount();else f.life.lock();f.finishInspection();await flush();
    if(close)assert.equal(f.lateSets,0);else assert.doesNotMatch(JSON.stringify(f.render()),/当前包未包含/);f.unmount();
  }
});

test('a failed new selection keeps the previously verified UNKNOWN original distinctly labelled and retires its old callback',async()=>{
  const f=fixture();f.button(f.render()).onPress();f.complete();await flush();const old=f.button(f.render(),true);
  f.button(f.render()).onPress();f.reject();await flush();const text=JSON.stringify(f.render());
  assert.ok(text.includes(original.transactionHash));assert.match(text,/下方仅为上次已读取的原记录/);assert.match(text,/链上结果未知/);assert.match(text,/查询暂不可用/);
  old.onPress();assert.equal(f.queries,2);f.unmount();
});
test('cold local results distinguish original operations even when the request and transaction hashes coincide',async()=>{
  const f=fixture({locale:'en'}),next={...original,operationDigest:'0x'+'a'.repeat(64)};
  f.button(f.render()).onPress();f.complete({...original,localResponse:true});await flush();
  const first=f.render(),old=f.button(first,true);
  assert.match(JSON.stringify(first),/Original operation digest/);
  assert.ok(JSON.stringify(first).includes(original.operationDigest));
  f.button(first).onPress();f.complete(next);await flush();
  const second=f.render(),text=JSON.stringify(second);
  assert.ok(text.includes(next.operationDigest));assert.ok(!text.includes(original.operationDigest));
  assert.match(text,/No local response found/);assert.doesNotMatch(text,/Local response found/);
  old.onPress();assert.deepEqual([...f.remotes],[undefined,undefined]);
  f.button(second,true).onPress();assert.deepEqual(f.remotes[2].prior,next);
  f.reject();await flush();f.unmount();
});
test('same locally selected V2 operation cannot erase a prior receipt or move back to signed-only',async()=>{
  const acknowledged={...original,localResponse:true};
  for(const changed of [original,{...original,submissionEntered:false},
    {...acknowledged,requestDigest:'0x'+'b'.repeat(64)},{...acknowledged,transactionHash:'0x'+'c'.repeat(64)}]){
    const f=fixture();f.button(f.render()).onPress();f.complete(acknowledged);await flush();
    const old=f.button(f.render(),true);
    f.button(f.render()).onPress();f.complete(changed);await flush();
    const text=JSON.stringify(f.render());
    assert.match(text,/同一原操作返回的记录不一致/);assert.equal(f.inspections,0);
    assert.match(text,/下方仅为上次已读取的原记录/);assert.match(text,/已找到本地回执/);
    assert.match(text,/链上结果未知/);assert.doesNotMatch(text,/本机未记录提交|本机未找到回执/);
    assert.ok(text.includes(original.transactionHash));assert.ok(text.includes(original.requestDigest));
    old.onPress();assert.deepEqual([...f.remotes],[undefined,undefined]);
    f.unmount();
  }
});
test('a failed hash recheck cannot promote a previous-only view; a fresh same-operation local receipt can replace it',async()=>{
  const f=fixture();f.button(f.render()).onPress();f.complete();await flush();
  f.button(f.render()).onPress();f.reject();await flush();
  f.button(f.render(),true).onPress();f.reject();await flush();
  const stale=JSON.stringify(f.render());
  assert.match(stale,/下方仅为上次已读取的原记录/);assert.match(stale,/暂时无法核对同一笔交易/);
  f.button(f.render()).onPress();f.complete({...original,localResponse:true});await flush();
  const fresh=JSON.stringify(f.render());assert.match(fresh,/已找到本地回执/);assert.match(fresh,/链上结果未知/);
  assert.doesNotMatch(fresh,/上次已读取|暂时无法核对同一笔交易/);
  assert.equal(f.queries,4);f.unmount();
});
test('legacy local reads remain distinct without guessing an operation from the request or hash',async()=>{
  const f=fixture();f.button(f.render()).onPress();f.complete({...original,localResponse:true});await flush();
  const {operationDigest,...legacy}=original;
  f.button(f.render()).onPress();f.complete({...legacy,retainedSignature:false});await flush();
  const text=JSON.stringify(f.render());assert.ok(!text.includes(operationDigest));
  assert.match(text,/本机未找到回执/);assert.doesNotMatch(text,/上次已读取|原操作摘要|用原哈希核对网络/);
  assert.deepEqual(f.remotes,[undefined,undefined]);f.unmount();
});
test('network changes and account invalidation prevent prior ACKs or operation digests from crossing scopes',async()=>{
  const f=fixture(),other={...original,networkId:'0x'+'d'.repeat(64)};
  f.button(f.render()).onPress();f.complete({...original,localResponse:true});await flush();
  f.button(f.render()).onPress();f.complete(other);await flush();
  const fresh=JSON.stringify(f.render());
  assert.ok(fresh.includes(other.networkId));assert.ok(!fresh.includes(original.networkId));
  assert.match(fresh,/本机未找到回执/);assert.doesNotMatch(fresh,/上次已读取|记录不一致/);
  const old=f.button(f.render(),true);old.onPress();f.life.setAccount(b);f.life.setAccount(a);
  assert.equal(f.remotes[2].signal.aborted,true);
  f.complete({...other,localResponse:true,gateway:'matched'});await flush();old.onPress();
  const cleared=JSON.stringify(f.render());
  assert.ok(!cleared.includes(other.operationDigest));assert.ok(!cleared.includes(other.transactionHash));
  assert.doesNotMatch(cleared,/上次已读取|网关已记录|已找到本地回执/);assert.equal(f.queries,3);f.unmount();
});
test('a prior signed-only result is not evidence of no submission after a failed refresh',async()=>{
  const f=fixture();f.button(f.render()).onPress();f.complete({...original,submissionEntered:false});await flush();
  assert.match(JSON.stringify(f.render()),/本机未记录提交/);
  f.button(f.render()).onPress();f.reject();await flush();
  const stale=JSON.stringify(f.render());assert.match(stale,/本次未核实提交状态/);
  assert.doesNotMatch(stale,/本机未记录提交|已尝试提交|用原哈希核对网络/);
  f.button(f.render()).onPress();f.complete(original);await flush();
  const updated=JSON.stringify(f.render());assert.match(updated,/已尝试提交/);
  assert.doesNotMatch(updated,/上次已读取|记录不一致/);f.unmount();
});
