import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {WalletOperationLifecycle} from "../security/operationLifecycle";
import {ModalActionGate} from "./modalActionGate";
import {readWalletPayLocalRecords} from "./walletPayLocalRecovery";
import {walletPayLocalRecoveryCopy} from "./walletPayLocalRecoveryCopy";
import {walletAppFlowCopy} from "../i18n/appFlowCopy";
import {SUPPORTED_LOCALES,type WalletLocale} from "../i18n/i18n";
const source=readFileSync(new URL("../../App.tsx",import.meta.url),"utf8");
const hooks=["useOperationScope","useModalActionGate"].map(name=>source.match(new RegExp(`function ${name}\\([^\\n]+`))![0]).join("\n");
const names=["NativeTransferHistoryModal","WalletPayHistoryModal","WalletLegacyInvoiceReferenceModal"] as const;
function harness(name:typeof names[number],retained:any=null,initialRecords:any[]=[],locale:WalletLocale="en",offlineQA=false){
  const start=source.indexOf(`function ${name}(`),end=source.indexOf("return <Modal",start);
  const body=source.slice(start,end)+`return {load,dismiss${name==="WalletPayHistoryModal"?",recover,find":""}};}\nreturn ${name}({account:{account:'original-account'},invoiceID:'controlled-invoice',close:closeHandler});`;
  const operations=new WalletOperationLifecycle();operations.setAccount("original-account");
  // Controlled lifecycle only; this does not bypass any device biometrics.
  const unlock=operations.scope().begin({requireUnlocked:false});operations.unlock(unlock);unlock.finish();
  const state:any[]=[],effects:Array<()=>void|(()=>void)>=[],cleanups:Array<()=>void>=[];
  const calls:Array<{kind:string;args:any[];resolve:(value:any)=>void;reject:(error:Error)=>void}>=[];let index=0;
  const read=(kind:string)=>(...args:any[])=>new Promise((resolve,reject)=>calls.push({kind,args,resolve,reject}));
  const localeContext={},integrationContext={};
  const context={walletPayLocalRecoveryCopy,readWalletPayLocalRecords,offlineQA,ModalActionGate,walletAppFlowCopy,useWalletOperations:()=>operations,useContext:(value:unknown)=>value===localeContext?locale:null,WalletLocaleContext:localeContext,WalletSignedPayIntegrationContext:integrationContext,
    useRef:(current:unknown)=>({current}),useMemo:(factory:()=>unknown)=>factory(),useEffect:(effect:()=>void|(()=>void))=>effects.push(effect),
    useState:(initial:any)=>{const position=index++;state[position]=name==="WalletPayHistoryModal"&&position===5?retained:position===0&&name!=="WalletLegacyInvoiceReferenceModal"?initialRecords:initial;return[state[position],(value:any)=>{state[position]=typeof value==="function"?value(state[position]):value}]},
    nativeOutbox:{history:read("history"),read:read("journal")},walletPayFlow:{findReceipt:read("find"),recovery:read("recovery"),history:read("receipts"),checkOriginal:read("check"),acknowledgeSettled:read("done")},
    WalletPayInvoiceClient:class{invoice=read("invoice")},chainClient:()=>({})};
  const compiled=ts.transpileModule(hooks+"\n"+body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  const handlers=new Function(...Object.keys(context),"closeHandler",compiled)(...Object.values(context),()=>{});
  // Execute the real scope and gate mount effects. History's last effect is
  // its auto-load; drive that same load handler explicitly to retain its promise.
  const mount=name==="WalletLegacyInvoiceReferenceModal"?effects:effects.slice(0,-1);
  for(const effect of mount){const cleanup=effect();if(cleanup)cleanups.push(cleanup)}
  return{handlers,operations,state,calls,unmount:()=>cleanups.forEach(fn=>fn())};
}
async function complete(h:ReturnType<typeof harness>,name:typeof names[number]){
  if(name==="WalletPayHistoryModal"){h.calls[0]!.resolve(null);await Promise.resolve();await Promise.resolve();h.calls[1]!.resolve({receipts:[],nextCursor:null});}
  else h.calls[0]!.resolve(name==="NativeTransferHistoryModal"?{records:[],nextCursor:null}:{id:"controlled-invoice"});
}
for(const name of names){
  test(`${name} actual handler prevents duplicate reads before React rerenders`,async()=>{
    const h=harness(name),pending=h.handlers.load(false);await h.handlers.load(false);assert.equal(h.calls.length,1);
    await complete(h,name);await pending;assert.equal(h.state[name==="WalletLegacyInvoiceReferenceModal"?1:3],false);h.unmount();
  });
  for(const boundary of ["lock","account","background","close","unmount"]){
    test(`${name} late results/errors are fenced after ${boundary}`,async()=>{
      for(const fail of [false,true]){
        const h=harness(name),pending=h.handlers.load(false);
        if(boundary==="lock")h.operations.lock();if(boundary==="account")h.operations.setAccount("other-account");
        if(boundary==="background")h.operations.setAppState("background");if(boundary==="close")h.handlers.dismiss();if(boundary==="unmount")h.unmount();
        const before=[...h.state];if(fail)h.calls[0]!.reject(Error("obsolete error"));else h.calls[0]!.resolve({obsolete:true});
        await pending;assert.deepEqual(h.state,before);assert.equal(h.calls.length,1);
        if(boundary==="close"||boundary==="unmount"){await h.handlers.load(false);assert.equal(h.calls.length,1);assert.deepEqual(h.state,before);}
        if(boundary!=="unmount")h.unmount();
      }
    });
  }
}
test("receipt check and archive share the read single-flight gate",async()=>{
  for(const mode of ["check","done"]){
    const h=harness("WalletPayHistoryModal",{hash:"controlled-hash",actions:["check","done"]});
    const initial=h.handlers.load(false);h.calls[0]!.resolve({hash:"controlled-hash",actions:["check","done"]});await Promise.resolve();h.calls[1]!.resolve({receipts:[],nextCursor:null});await initial;
    const pending=h.handlers.recover(mode);await h.handlers.recover(mode);await h.handlers.load(false);
    assert.equal(h.calls.length,3);assert.equal(h.calls[2]!.kind,mode);
    h.handlers.dismiss();h.calls[2]!.resolve(null);await pending;assert.equal(h.calls.length,3);h.unmount();
  }
});
test("Pay receipt page returning after account change cannot append or replace retained records",async()=>{
  const h=harness("WalletPayHistoryModal"),pending=h.handlers.load(false);
  h.calls[0]!.resolve(null);await Promise.resolve();assert.equal(h.calls.length,2);
  h.operations.setAccount("other-account");const before=[...h.state];
  h.calls[1]!.resolve({receipts:[{binding:{hash:"obsolete"}}],nextCursor:"obsolete"});await pending;
  assert.deepEqual(h.state,before);h.unmount();
});
test("repeated Pay receipt page is rejected without duplicating the original receipt",async()=>{
  const saved={binding:{hash:"original"}},h=harness("WalletPayHistoryModal",null,[saved]),pending=h.handlers.load(true);
  h.calls[0]!.resolve(null);await Promise.resolve();h.calls[1]!.resolve({receipts:[saved],nextCursor:"original"});await pending;
  assert.deepEqual(h.state[0],[saved]);assert.match(h.state[4],/could not all be checked/);assert.equal(h.state[3],false);h.unmount();
});
for(const name of names)test(`${name} releases a failed action for an explicit retry`,async()=>{
  const h=harness(name),first=h.handlers.load(false);h.calls[0]!.reject(Error("read unavailable"));
  if(name==="WalletPayHistoryModal"){await Promise.resolve();h.calls[1]!.reject(Error("receipt read unavailable"));}
  await first;
  const next=h.handlers.load(false);const nextIndex=name==="WalletPayHistoryModal"?2:1;assert.equal(h.calls.length,nextIndex+1);h.handlers.dismiss();h.calls[nextIndex]!.resolve(null);await next;h.unmount();
});

test("actual composed history and invoice error handlers use the selected locale in all twelve languages",async()=>{
  const messages={
    NativeTransferHistoryModal:"Saved transfers could not be verified. Existing records and the original transfer remain protected. Try again; no replacement is permitted.",
    WalletPayHistoryModal:"Saved receipts could not be verified. Original records are kept; this does not permit paying again.",
    WalletLegacyInvoiceReferenceModal:"The invoice could not be verified at the configured Pay service. Nothing was signed. Try again or cancel.",
  };
  for(const name of names)for(const locale of SUPPORTED_LOCALES){
    const h=harness(name,null,[],locale),pending=h.handlers.load(false);
    h.calls[0]!.reject(Error("controlled unavailable"));
    if(name==="WalletPayHistoryModal"){await Promise.resolve();h.calls[1]!.reject(Error("controlled receipt unavailable"));}
    await pending;
    assert.equal(h.state[name==="WalletLegacyInvoiceReferenceModal"?2:4],name==="WalletPayHistoryModal"?walletPayLocalRecoveryCopy(locale):walletAppFlowCopy(locale,messages[name]),name+": "+locale);
    h.unmount();
  }
});

test("offline receipts retain the same original and cannot check the network or finish",async()=>{
  const retained={hash:"original",actions:["check","done"]},h=harness("WalletPayHistoryModal",retained,[],"en",true);
  const pending=h.handlers.load(false);
  assert.equal(h.calls[0]!.kind,"recovery");h.calls[0]!.resolve(retained);
  await Promise.resolve();
  assert.equal(h.calls[1]!.kind,"receipts");h.calls[1]!.resolve({receipts:[],nextCursor:null});await pending;
  for(const mode of ["check","done"]){const attempt=h.handlers.recover(mode);assert.equal(h.calls.length,2);await attempt;}
  assert.deepEqual(h.calls.map(call=>call.kind),["recovery","receipts"]);
  assert.equal(h.state[5],retained);h.unmount();
});
test("offline history reads public data only and rejects a late result on account change",async()=>{
  for(const stale of [false,true]){
    const h=harness("NativeTransferHistoryModal",null,[],"en",true);
    const pending=h.handlers.load(false);
    assert.equal(h.calls[0]!.kind,"journal");
    if(stale)h.operations.setAccount("next-account");
    h.calls[0]!.resolve({account:"original-account",phase:"unknown",hash:"original",origin:"original-origin",payload:"private-to-outbox"});
    await Promise.resolve();
    if(stale){await pending;assert.equal(h.calls.length,1);assert.equal(h.state[5],null)}
    else{
      assert.equal(h.calls[1]!.kind,"history");assert.equal(h.calls[1]!.args[4],"read-only");
      h.calls[1]!.resolve({records:[],nextCursor:null});await pending;
      assert.deepEqual(h.state[5],{done:false,hash:"original",origin:"original-origin"});
    }
    h.unmount();
  }
});
test("local Pay receipt lookup shares the original-account gate and discards late reads without network or release",async()=>{
  for(const boundary of ["active","lock","account","close","unmount","missing"]){
    const h=harness("WalletPayHistoryModal",null,[],"en",true);
    const pending=h.handlers.find("invoice-001");
    await h.handlers.load(false);await h.handlers.find("invoice-002");
    assert.equal(h.calls.length,1);
    const lookup=h.calls[0]!;
    assert.equal(lookup.kind,"find");
    assert.deepEqual(lookup.args.slice(0,2),["original-account","invoice-001"]);
    if(boundary==="lock")h.operations.lock();
    if(boundary==="account")h.operations.setAccount("other-account");
    if(boundary==="close")h.handlers.dismiss();
    if(boundary==="unmount")h.unmount();
    const record={binding:{hash:"original-hash"}};
    lookup.resolve(boundary==="missing"?null:record);await pending;
    assert.equal(h.state[8],boundary==="active"?record:null);
    if(boundary==="missing")assert.match(h.state[4],/does not permit paying again/);
    else assert.equal(h.state[4],null);
    assert.equal(h.calls.length,1);h.unmount();
  }
});

test("Pay history still reads saved receipts after an unreadable retained original",async()=>{
  const saved={binding:{hash:"archived-original"}},h=harness("WalletPayHistoryModal",{hash:"stale-retained",actions:["done"]});
  const pending=h.handlers.load(false);h.calls[0]!.reject(Error("original unknown"));await Promise.resolve();
  assert.equal(h.calls.length,2);assert.equal(h.calls[1]!.kind,"receipts");
  h.calls[1]!.resolve({receipts:[saved],nextCursor:null});await pending;
  assert.deepEqual(h.state[0],[saved]);assert.equal(h.state[5],null);assert.equal(h.state[9],true);
  assert.match(h.state[4],/do not pay again/);assert.equal(h.state[3],false);h.unmount();
});

test("stale Pay completion callbacks cannot archive after a partial read or before any verified read",async()=>{
  const retained={hash:"original",actions:["done"]},h=harness("WalletPayHistoryModal",retained);
  await h.handlers.recover("done");assert.equal(h.calls.length,0);
  const initial=h.handlers.load(false);h.calls[0]!.resolve(retained);await Promise.resolve();h.calls[1]!.resolve({receipts:[],nextCursor:null});await initial;
  const refresh=h.handlers.load(false);h.calls[2]!.reject(Error("original unavailable"));await Promise.resolve();h.calls[3]!.resolve({receipts:[],nextCursor:null});await refresh;
  await h.handlers.recover("done");assert.equal(h.calls.length,4);assert.equal(h.state[5],null);assert.equal(h.state[9],true);h.unmount();
});

test("actual Pay JSX keeps partial originals visible but hides every completion or network action",()=>{
  const file=ts.createSourceFile("App.tsx",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const declaration=file.statements.find((node):node is ts.FunctionDeclaration=>ts.isFunctionDeclaration(node)&&node.name?.text==="WalletPayHistoryModal")!;
  const statement=declaration.body!.statements.find((node):node is ts.ReturnStatement=>ts.isReturnStatement(node))!;
  const expression=ts.createPrinter().printNode(ts.EmitHint.Expression,statement.expression!,file);
  const js=ts.transpileModule("return ("+expression+");",{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,jsxFactory:"h"}}).outputText;
  // Public render fixture only. No actor, OS holder, business approval or effect.
  const h=(type:string,props:any,...children:any[])=>({type,props:props??{},children:children.flat(Infinity).filter(value=>value!==false&&value!==null&&value!==undefined)});
  const noop=()=>{};
  const base:any={h,React:{Fragment:"Fragment"},Modal:"Modal",Sheet:"Sheet",View:"View",Text:"Text",ReviewRow:"ReviewRow",InfoCard:"InfoCard",Button:"Button",SecondaryButton:"SecondaryButton",TextInput:"TextInput",WalletSignedPayModal:"WalletSignedPayModal",
    MODAL_ANIMATION:"none",styles:{},c:(en:string)=>walletAppFlowCopy("en",en),locale:"en",account:{account:"isolated-render-account"},dismiss:noop,
    recovery:{hash:"isolated-original-hash",state:"settled",actions:["check","done"],invoice:{id:"isolated-invoice",merchant:"Isolated render merchant",payoutAddress:"isolated-recipient",amount:25}},
    offlineQA:false,busy:false,reference:"",error:null,loaded:true,receipts:[],found:null,cursor:null,signedHistory:false,integration:null,
    setReference:noop,setFound:noop,setError:noop,find:noop,load:noop,recover:noop,setSignedHistory:noop};
  const nodes=(tree:any):any[]=>tree&&typeof tree==="object"?[tree,...tree.children.flatMap(nodes)]:[];
  for(const recordsIncomplete of [true,false]){
    const context={...base,recordsIncomplete};
    const tree=new Function(...Object.keys(context),js)(...Object.values(context)),shown=nodes(tree);
    assert.ok(shown.some(node=>node.type==="ReviewRow"&&node.props.value==="isolated-original-hash"));
    for(const label of ["Check original payment","Save reviewed receipt and finish"])
      assert.equal(shown.some(node=>node.type==="Button"&&node.props.label===label),!recordsIncomplete,label);
  }
});
