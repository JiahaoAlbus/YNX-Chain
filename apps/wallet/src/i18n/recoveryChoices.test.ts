import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {SUPPORTED_LOCALES,walletCopy,type WalletLocale} from "./i18n";
import {recoveryChoices} from "./recoveryChoices";
import {recoveryScope} from "./recoveryScope";
import {setupCopy} from "./setupCopy";
import {ModalActionGate} from "../state/modalActionGate";

// Exercise the actual format and length controls. Stop at the host callback;
// this language test never requests device authentication or a recovery key.
const app=readFileSync(new URL("../../App.tsx",import.meta.url),"utf8");
const source=app.slice(app.indexOf("function SetupModal("),app.indexOf("function FaucetModal("));
const code=ts.transpileModule(source+"\nreturn SetupModal(props)",{compilerOptions:{
  target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React,module:ts.ModuleKind.None,
}}).outputText;
function controls(locale:WalletLocale,mode:"create"|"import"|"recover"){
  let current=true;
  const calls:unknown[]=[];
  const buttons:Array<{label:string;onPress:()=>void}>=[];
  const text:string[]=[];
  const context={
    React:{createElement(type:string,props:any,...children:unknown[]){
      if(type==="button")buttons.push(props);
      if(type==="text")text.push(String(children[0]));
      if(type==="sheet")text.push(props.title);
    }},
    MODAL_ANIMATION:"none",Platform:{OS:"android"},setupCopy,WalletLocaleContext:{},WalletRecoveryContext:{},walletCopy,recoveryChoices,ModalActionGate,
    useContext:()=>locale,useWalletOperations:()=>({}),useOperationScope:()=>({}),
    useMemo:(create:()=>unknown)=>create(),useEffect:()=>{},useRef:(value:unknown)=>({current:value}),
    useState:(value:unknown)=>[typeof value==="function"?value():value,(next:unknown)=>{
      if(next==="private-key"||next==="mnemonic")calls.push(next);
    }],
    reviewRecoveryKey:()=>({kind:"empty"}),styles:{},Modal:"modal",Sheet:"sheet",Text:"text",
    Button:"button",SecondaryButton:"button",
  };
  new Function(...Object.keys(context),"props",code)(...Object.values(context),
    {mode,setupRevision:1,isSetupCurrent:()=>current,pending:null,accounts:[],busy:false,createMnemonic:(n:number)=>calls.push(n)});
  return {calls,buttons,text,close:()=>{current=false}};
}

for(const locale of SUPPORTED_LOCALES)test(`account setup choices use ${locale} and retain both original actions`,()=>{
  const words=recoveryChoices(locale);
  const guide=recoveryScope(locale);
  for(const [key,value] of Object.entries(guide)){
    assert.ok(value.trim(),key);
    if(locale!=="en")assert.notEqual(value,recoveryScope("en")[key as keyof typeof guide]);
  }
  assert.match(guide.separate,/PQ/);assert.match(guide.limit,/PQ/);assert.match(guide.readOnly,/60/);
  assert.ok(words.explain.includes(guide.limit));assert.ok(words.scope.includes(guide.limit));
  for(const value of Object.values(words))assert.ok(value.trim());
  if(locale!=="en")assert.notEqual(words.title,recoveryChoices("en").title);
  const create=controls(locale,"create");
  assert.deepEqual(create.text,[words.explain,words.title]);
  assert.deepEqual(create.buttons.map(button=>button.label),[words.twelve,words.twentyFour]);
  assert.match(words.twelve,/12/);assert.match(words.twentyFour,/24/);
  assert.deepEqual(create.calls,[]);
  create.buttons.forEach(b=>b.onPress());create.close();create.buttons.forEach(b=>b.onPress());
  assert.deepEqual(create.calls,[12,24]);
  for(const mode of ["import","recover"] as const){
    const read=controls(locale,mode);
    assert.ok(read.text.includes(setupCopy(locale,"importWindow")));assert.ok(read.text.includes(words.scope));assert.match(words.scope,/YNX/);
    assert.deepEqual(read.buttons.map(button=>button.label),[words.mnemonic,words.legacy]);
    assert.deepEqual(read.calls,[]);
    read.buttons.forEach(b=>b.onPress());read.close();read.buttons.forEach(b=>b.onPress());
    assert.deepEqual(read.calls,["mnemonic","private-key"]);
  }
});
