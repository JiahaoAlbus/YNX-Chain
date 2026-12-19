import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {evmAddressFromYNX,ynxAddressFromEVM} from "@ynx-chain/wallet-auth";
import {WalletOperationLifecycle} from "./security/operationLifecycle";
import * as ledger from "./chain/isolatedAccount";
import {ISOLATED_PREVIEW_MS} from "./state/isolatedTransferPreview";
import {admitIsolatedLab,phoneLabNotice} from "./chain/isolatedLabAdmission";
import {labCopy,labFreshness} from "./i18n/ledgerLabCopy";

const a=ynxAddressFromEVM("0x"+"11".repeat(20)),b=ynxAddressFromEVM("0x"+"22".repeat(20));
const app=readFileSync(new URL("../App.tsx",import.meta.url),"utf8");
const component=app.slice(app.indexOf("function LedgerObservation("),app.indexOf("function LocalReviewHistory("));
const code=ts.transpileModule(component,{fileName:"App.tsx",compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));
function wire(absent=false,height="7"){
  const nativeGenesisHash="a".repeat(64),cometGenesisSHA256="b".repeat(64),migrationStateHash="c".repeat(64);
  return {pins:nativeGenesisHash+cometGenesisSHA256+migrationStateHash,
    value:{owner:evmAddressFromYNX(a),...(absent?{absent:true,balance:null,nonce:null}:{balance:"9223372036854775807",nonce:"937"}),
      identity:{version:"ynx-pq-wallet-identity-v1",source:"configured-abci-bootstrap",recordsView:"committed",
      hashAlgorithm:"sha256",nativeChainId:"6423",nativeGenesisHash,cometChainId:"ynx_6423-1",cometGenesisSHA256,
      migrationStateHash,migrationHeight:"1",initialHeight:"2",currentStateHeight:height,currentStateAppHash:"d".repeat(64)}}};
}

function fixture(phone=false,locale="en"){
  let wall=1_800_000_000_000,mono=100,calls=0,cursor=0,clockAvailable=true;
  const updates:unknown[]=[],delays:number[]=[];
  const life=new WalletOperationLifecycle(()=>wall);
  life.setAccount(a);
  const unlock=()=>{const lease=life.scope().begin({requireUnlocked:false});life.unlock(lease);lease.finish()};
  unlock();
  const scope=life.scope();
  life.subscribe(()=>scope.cancel());
  let resolve!:(value:unknown)=>void,reject!:(err:unknown)=>void;
  const bridge={transport:phone?"tlsPhoneLab":"tlsLab",buildType:phone?"deviceLab":"custodyLab",
    observe:(owner:string)=>{assert.equal(owner,evmAddressFromYNX(a));calls++;
      return new Promise((finish,fail)=>{resolve=finish;reject=fail})}};
  const props={account:a,locale},NativeModules={YNXIsolatedLedger:bridge};
  const slots:any[]=[],effects:Array<()=>void>=[],timers=new Set<()=>void>();
  const listeners=new Set<(state:string)=>void>();
  const AppState={currentState:"active",addEventListener:(_:string,fn:(state:string)=>void)=>{
    listeners.add(fn);return {remove:()=>listeners.delete(fn)}}};
  const context={...ledger,ISOLATED_PREVIEW_MS,phoneLabNotice,labCopy,labFreshness,isolatedLab:true,observerQA:false,deviceLab:phone,
    useWalletOperations:()=>life,useOperationScope:()=>scope,observations:new ledger.LabObservations(),NativeModules,AppState,
    readIsolatedLabMode:()=>admitIsolatedLab({platform:"android",applicationId:"com.ynxweb4.wallet",
      versionName:phone?"1.0.71-testnet-preview-device-lab":"1.0.70-testnet-preview-custody-lab",
      versionCode:phone?"77":"76",buildType:NativeModules.YNXIsolatedLedger.buildType,transport:NativeModules.YNXIsolatedLedger.transport}),
    useState(value:unknown){const n=cursor++;slots[n]??={value};
      return [slots[n].value,(v:unknown)=>{updates.push(n);slots[n].value=typeof v==="function"?v(slots[n].value):v}]},
    useRef(value:unknown){const n=cursor++;return slots[n]??(slots[n]={current:value})},
    useEffect(fn:()=>unknown,deps:unknown[]){const n=cursor++,s=slots[n];
      if(!s||s.deps.length!==deps.length||deps.some((v,i)=>v!==s.deps[i]))
        effects.push(()=>{s?.cleanup?.();slots[n]={deps,cleanup:fn()}})},
    Date:{now:()=>wall},performance:{now:()=>{if(!clockAvailable)throw Error("unavailable");return mono}},
    setTimeout:(fn:()=>void,ms:number)=>{delays.push(ms);timers.add(fn);return fn},clearTimeout:(fn:()=>void)=>timers.delete(fn),
    View:"View",Text:"Text",SecondaryButton:"button",styles:{},
    React:{Fragment:"fragment",createElement:(type:string,props:unknown,...children:unknown[])=>({type,props,children})}};
  const fn=new Function(...Object.keys(context),code+"\nreturn LedgerObservation;")(...Object.values(context));
  const render=()=>{cursor=0;const tree=fn(props);for(const effect of effects.splice(0))effect();return tree};
  const button=()=>render().children.find((v:any)=>v?.type==="button").props;
  return {button,props,life,unlock,bridge,NativeModules,timers,listeners,updates,delays,get calls(){return calls},
    text:()=>JSON.stringify(render()),async complete(absent=false,height="7"){resolve(wire(absent,height));await settle()},
    async fail(code:string){reject({code});await settle()},
    clock(available:boolean){clockAvailable=available},
    advance(ms:number,elapsed=ms){wall+=ms;mono+=elapsed},
    tick(){for(const timer of [...timers]){timers.delete(timer);timer()}},
    transition(state:string){AppState.currentState=state;life.setAppState(state);for(const listener of listeners)listener(state)},
    unmount(){for(const slot of slots)slot.cleanup?.();scope.cancel()}};
}

const stale=/9223372036854775807|937|Account not recorded|HTTPS certificate verified/;
for(const absent of [false,true])test("dashboard expires "+(absent?"unrecorded status":"balance, nonce and height")+" without a network request",async()=>{
    const f=fixture(absent);
    f.button().onPress();await f.complete(absent);
    assert.match(f.text(),absent?/Account not recorded/:/9223372036854775807/);
    f.advance(ISOLATED_PREVIEW_MS);f.tick();
    const expired=f.text();
    assert.doesNotMatch(expired,stale);
    assert.match(expired,/expired/i);
    assert.equal(f.calls,1);assert.equal(f.button().disabled,false);
});
test("inactive to active cannot resurrect a previous result",async()=>{
  const f=fixture();f.button().onPress();await f.complete();
  assert.match(f.text(),/9223372036854775807/);
  f.transition("inactive");f.transition("active");
  assert.doesNotMatch(f.text(),stale);assert.equal(f.calls,1);
});

test("both clocks are absolute limits; rollback, suspended timers and invalid clocks retire a read",async()=>{
  for(const [wall,mono] of [[29_000,0],[0,29_000],[-1,1],[1,-1],[1,NaN]] as const){
    const f=fixture();f.button().onPress();f.advance(1000);await f.complete();
    // A one-second response has 29 seconds of the original window left.
    assert.ok(f.text().includes(labFreshness("en",1_800_000_030_000)));
    assert.ok(!f.text().includes(labFreshness("en",1_800_000_031_000)));
    f.advance(wall,mono);
    // Re-render before the timer can run.
    assert.match(f.text(),/expired/i);assert.doesNotMatch(f.text(),stale);
    f.advance(5,5);assert.doesNotMatch(f.text(),stale);f.unmount();
  }
});

test("slow reply never refreshes its own deadline or advances the retained height",async()=>{
  for(const [wall,mono] of [[30_000,30_000],[1,30_000],[-1,50]] as const){
    const f=fixture();const first=f.button();
    first.onPress();first.onPress();assert.equal(f.calls,1);f.text();
    f.advance(wall,mono);f.tick();
    assert.match(f.text(),/Waiting for it to finish/);
    assert.equal(f.button().disabled,true);first.onPress();assert.equal(f.calls,1);
    await f.complete(false,"100");
    assert.match(f.text(),/expired/i);assert.doesNotMatch(f.text(),stale);
    assert.equal(f.button().disabled,false);
    f.button().onPress();await f.complete(false,"7");
    assert.match(f.text(),/9223372036854775807/);assert.equal(f.calls,2);
    f.unmount();
  }
});

test("explicit retry clears previous values; TLS/timeout/disconnection do not display stale data or zero",async()=>{
  const f=fixture(true);
  for(const [code,reason] of [["LAB_TLS",/certificate/],["LAB_TIMEOUT",/timed out/],["LAB_UNAVAILABLE",/unavailable/]] as const){
    f.button().onPress();await f.complete();assert.match(f.text(),/937/);
    const [timer]=f.timers;
    f.button().onPress();assert.doesNotMatch(f.text(),stale);
    await f.fail(code);timer?.();
    const text=f.text();
    assert.match(text,reason);assert.doesNotMatch(text,stale);assert.doesNotMatch(text,/YNXT|Nonce /);
    assert.equal(f.button().disabled,false);
  }
  f.unmount();
});

test("a replaced transport, account change, lock or background clears the snapshot before effects",async()=>{
  for(const action of ["transport","bridge","switch","lock","background"]){
    const f=fixture(true);const old=f.button();old.onPress();await f.complete();
    assert.match(f.text(),/9223372036854775807/);
    if(action==="transport")f.bridge.transport="tlsLab";
    if(action==="bridge")f.NativeModules.YNXIsolatedLedger={...f.bridge};
    if(action==="switch"){f.life.setAccount(b);f.props.account=b}
    if(action==="lock")f.life.lock();
    if(action==="background")f.transition("background");
    assert.doesNotMatch(f.text(),stale);
    old.onPress();assert.equal(f.calls,1);
    if(action==="switch"){f.life.setAccount(a);f.props.account=a}
    if(action==="transport")f.bridge.transport="tlsPhoneLab";
    if(action==="bridge")f.NativeModules.YNXIsolatedLedger=f.bridge;
    if(action==="background")f.transition("active");
    if(!f.life.isUnlocked())f.unlock();
    assert.doesNotMatch(f.text(),stale);assert.equal(f.calls,1);
    f.unmount();assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);
  }
});

test("suspended in-flight reads stay single-flight and late delivery does not poison a fresh read",async()=>{
  for(const action of ["inactive","switch","bridge","unmount"]){
    const f=fixture();f.button().onPress();f.text();
    if(action==="inactive"){f.transition("inactive");f.transition("active")}
    if(action==="switch"){f.life.setAccount(b);f.life.setAccount(a)}
    if(action==="bridge"){f.NativeModules.YNXIsolatedLedger={...f.bridge};f.text()}
    if(action==="unmount")f.unmount();
    else {f.button().onPress();assert.equal(f.calls,1)}
    await f.complete(false,"100");
    if(action!=="unmount"){
      assert.doesNotMatch(f.text(),stale);
      f.button().onPress();await f.complete();
      assert.match(f.text(),/9223372036854775807/);f.unmount();
    }
    assert.equal(f.timers.size,0);assert.equal(f.listeners.size,0);
  }
});

test("stable local expiry and explicit reread use the selected locale and expire exactly at the shared cutoff",async()=>{
  for(const [locale,notice] of [["zh-Hans","观测已过期"],["zh-Hant","觀測已過期"]] as const){
    const f=fixture(false,locale);f.button().onPress();await f.complete();
    const cutoff=labFreshness(locale,1_800_000_030_000);
    assert.ok(f.text().includes(cutoff));
    f.advance(ISOLATED_PREVIEW_MS-1);f.tick();assert.ok(f.text().includes(cutoff));
    assert.equal(f.delays.at(-1),1);
    f.advance(1);f.tick();assert.ok(f.text().includes(notice));
    assert.equal(f.calls,1);f.button().onPress();await f.complete();
    assert.ok(f.text().includes(labFreshness(locale,1_800_000_060_000)));f.unmount();
  }
});

test("losing the monotonic clock hides a displayed result and cannot trap a new request in loading",async()=>{
  const f=fixture();
  f.button().onPress();await f.complete();assert.match(f.text(),/937/);
  f.clock(false);f.tick();assert.doesNotMatch(f.text(),stale);
  f.button().onPress();assert.equal(f.calls,1);assert.equal(f.button().disabled,false);
  f.clock(true);f.button().onPress();await f.complete();
  assert.match(f.text(),/937/);assert.equal(f.calls,2);f.unmount();
});

for(const absent of [false,true])test("one-second safety checks are silent for a valid "+(absent?"absent result":"balance")+" and retire it once",async()=>{
  const f=fixture(false,"zh-Hans");
  f.button().onPress();await f.complete(absent);
  const first=f.text(),writes=f.updates.length;
  for(let i=0;i<29;i++){
    assert.equal(f.timers.size,1);assert.equal(f.delays.at(-1),1000);
    f.advance(1000);f.tick();
    assert.equal(f.updates.length,writes,"a valid check must not schedule a new React render");
  }
  assert.equal(f.text(),first);
  f.advance(1000);f.tick();
  assert.equal(f.updates.length,writes+1);assert.equal(f.timers.size,0);
  const retired=f.text();assert.match(retired,/观测已过期/);
  assert.doesNotMatch(retired,/9223372036854775807|937|尚未收录|已核对|有效至/);
  assert.equal(f.calls,1);f.unmount();
});

test("a silent check catches lost account ownership or a broken clock before any new render",async()=>{
  for(const change of ["transport","bridge","rollback","invalid","elapsed"] as const){
    const f=fixture();f.button().onPress();await f.complete();f.text();
    const writes=f.updates.length;
    if(change==="transport")f.bridge.transport="tlsPhoneLab";
    if(change==="bridge")f.NativeModules.YNXIsolatedLedger={...f.bridge};
    if(change==="rollback")f.advance(1,-1);
    if(change==="invalid")f.clock(false);
    if(change==="elapsed")f.advance(0,ISOLATED_PREVIEW_MS);
    f.tick();
    assert.equal(f.updates.length,writes+1,change);
    assert.equal(f.timers.size,0);assert.doesNotMatch(f.text(),stale);
    assert.equal(f.calls,1);f.unmount();
  }
});

test("a retired timer cannot change the next observation or arm an extra check",async()=>{
  const f=fixture();f.button().onPress();await f.complete();f.text();const [old]=f.timers;
  f.advance(15_000);f.button().onPress();f.text();await f.complete(false,"9");
  const next=f.text(),writes=f.updates.length;assert.equal(f.timers.size,1);
  f.advance(15_000);old!();
  assert.equal(f.updates.length,writes);assert.equal(f.timers.size,1);assert.equal(f.text(),next);
  assert.equal(f.calls,2);f.unmount();assert.equal(f.timers.size,0);
});
