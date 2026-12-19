import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import ts from "typescript";
import {translate,type WalletLocale} from "../i18n/i18n";
import {recoveryChoices} from "../i18n/recoveryChoices";
import {recoveryScope} from "../i18n/recoveryScope";
import {RECOVERY_DISPLAY_MS,WalletOperationLifecycle} from "../security/operationLifecycle";

// Execute the actual account export entry with the real operation lifecycle.
// Only public labels are supplied. There is no signing, key or storage backend.
const source=readFileSync(new URL("../../App.tsx",import.meta.url),"utf8");
const body=source.slice(source.indexOf("function RecoveryExportModal("),source.indexOf("function RenameModal("));
const compiled=ts.transpileModule(body,{fileName:"App.tsx",compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React,
}}).outputText;
const flush=()=>new Promise<void>(resolve=>setImmediate(resolve));

function fixture(kind:"mnemonic"|"private-key",locale:WalletLocale="zh-Hans"){
  let now=0,closed=0,cursor=0,visible=true;
  const lifecycle=new WalletOperationLifecycle(()=>now);
  const account={account:"PUBLIC account",accountPublicKey:"PUBLIC identifier"};
  lifecycle.setAccount(account.account);
  const unlock=lifecycle.scope().begin({requireUnlocked:false});
  lifecycle.unlock(unlock);unlock.finish();
  const scope=lifecycle.scope();
  const slots:any[]=[],effects:Array<()=>void>=[],actions:string[]=[],timers=new Set<()=>void>();
  let release!:()=>void;
  const barrier=new Promise<void>(resolve=>release=resolve);
  const context={
    React:{Fragment:"Fragment",createElement:(type:string,props:any,...children:any[])=>({type,props:props??{},children})},
    ...Object.fromEntries([...body.matchAll(/<([A-Z]\w*)[ />]/g)].map(([,name])=>[name,name])),
    styles:{},ACTIVE_COLORS:{},WalletLocaleContext:{},useContext:()=>locale,
    recoveryScope,recoveryChoices,translate,RECOVERY_DISPLAY_MS,useWalletOperations:()=>lifecycle,useOperationScope:()=>scope,
    useState(initial:unknown){
      const id=cursor++;if(!(id in slots))slots[id]=initial;
      return [slots[id],(next:unknown)=>{slots[id]=next}];
    },
    useRef(initial:unknown){const id=cursor++;return slots[id]??(slots[id]={current:initial})},
    useEffect(effect:()=>unknown,deps:unknown[]){
      const id=cursor++,old=slots[id];
      if(!old||!old.deps.every((v:unknown,i:number)=>Object.is(v,deps[i]))){
        effects.push(()=>{old?.cleanup?.();slots[id]={deps,cleanup:effect()}});
      }
    },
    setTimeout(fn:()=>void,ms:number){assert.equal(ms,RECOVERY_DISPLAY_MS);timers.add(fn);return fn},
    clearTimeout:(fn:()=>void)=>timers.delete(fn),
    preventScreenCaptureAsync:async()=>{actions.push("protection")},
    allowScreenCaptureAsync:async()=>{actions.push("released")},
    authorizeLocalKeyUse:async(reason:string)=>{actions.push(reason);await barrier},
    repository:{async accountRecoveryMaterial(name:string,guard:()=>void){
      guard();assert.equal(name,account.account);actions.push("read");
      return kind==="mnemonic"?{kind,material:{phrase:"PUBLIC words",entropyHex:"OTHER FIELD",secretHex:"OTHER FIELD"}}
        :{kind,secretHex:"PUBLIC legacy"};
    }},
    message:()=>"unavailable",
  };
  const run=new Function(...Object.keys(context),compiled+"\nreturn RecoveryExportModal;")(...Object.values(context));
  function render(){
    cursor=0;
    const ui=run({visible,account,close:()=>{closed++;visible=false}});
    for(const fn of effects.splice(0))fn();
    return ui;
  }
  return{render,release,lifecycle,actions,timers,expire(){now=RECOVERY_DISPLAY_MS},get closed(){return closed}};
}

test("the existing account sends only a display phrase after protection, authentication and a single guarded read",async()=>{
  const f=fixture("mnemonic");
  f.render();await flush();
  assert.deepEqual(f.actions,["protection","recovery-view"]);
  assert.doesNotMatch(JSON.stringify(f.render()),/PUBLIC words/);
  f.release();await flush();const page=f.render();
  assert.equal(page.type,"MnemonicAccountModal");
  assert.equal(page.props.mode,"view");assert.equal(page.props.phrase,"PUBLIC words");
  assert.doesNotMatch(JSON.stringify(page),/OTHER FIELD/);
  for(const name of ["backup","onConfirmBackup","onImport"])assert.equal(Object.hasOwn(page.props,name),false);
  page.props.assertCurrent();page.props.onClose();page.props.onClose();
  assert.throws(page.props.assertCurrent);assert.equal(f.closed,1);
  assert.doesNotMatch(JSON.stringify(f.render()),/PUBLIC words/);
  assert.deepEqual(f.actions,["protection","recovery-view","read","released"]);
  assert.equal(f.timers.size,0);
});

for(const kind of ["mnemonic","private-key"] as const){
  test(kind+" display cannot survive a lock, replacement account, backgrounding or parent expiry",async()=>{
    for(const reason of ["lock","account","background","deadline"]){
      const f=fixture(kind);
      f.render();f.release();await flush();
      const ui=f.render();
      if(kind==="mnemonic")ui.props.assertCurrent();
      else{
        const text=JSON.stringify(ui);
        assert.ok(text.includes(recoveryScope("zh-Hans").readOnly));
        assert.ok(text.includes(recoveryChoices("zh-Hans").scope));
        assert.match(text,/PUBLIC legacy/);
        assert.doesNotMatch(text,/Replacement-device boundary|Gateway|Offline recovery key/);
      }
      if(reason==="lock")f.lifecycle.lock();
      if(reason==="account")f.lifecycle.setAccount("OTHER");
      if(reason==="background")f.lifecycle.setAppState("background");
      if(reason==="deadline")f.expire();
      if(kind==="mnemonic")assert.throws(ui.props.assertCurrent);
      assert.doesNotMatch(JSON.stringify(f.render()),/PUBLIC words|PUBLIC legacy/);
      assert.deepEqual(f.actions,["protection","recovery-view","read"]);
      for(const timer of f.timers)timer();
      assert.equal(f.closed,1);
    }
  });
  test(kind+" late biometric completion cannot read or show material after the view closes",async()=>{
    const f=fixture(kind);
    f.render();await flush();f.render().props.onRequestClose();
    f.render();f.release();await flush();
    assert.equal(f.closed,1);
    assert.doesNotMatch(JSON.stringify(f.render()),/PUBLIC words|PUBLIC legacy/);
    assert.deepEqual(f.actions,["protection","recovery-view","released"]);
  });
}
