import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import ts from "typescript";
import {mnemonicCopy} from "../i18n/mnemonicCopy";
import {recoveryScope} from "../i18n/recoveryScope";
import {SUPPORTED_LOCALES} from "../i18n/i18n";

const source=readFileSync(new URL("./MnemonicAccountModal.tsx",import.meta.url),"utf8");
const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function deferred(){let resolve!:(value?:unknown)=>void,reject!:(error:Error)=>void;const promise=new Promise((a,b)=>{resolve=a;reject=b});return{promise,resolve,reject}}
function fixture(mode:"backup"|"import"|"view"="backup",locale="en"){
  const slots:any[]=[],pendingEffects:Array<()=>void>=[],capture=deferred(),allowed:string[]=[],importing=deferred(),timers:Array<()=>void>=[];
  let cursor=0,listeners:Array<(state:string)=>void>=[],closes=0,imports=0,confirms=0,appState="active",current=true;
  const same=(a:unknown[]|undefined,b:unknown[])=>Boolean(a&&a.length===b.length&&a.every((v,i)=>Object.is(v,b[i])));
  const react={
    useMemo(fn:()=>unknown,deps:unknown[]){const n=cursor++,slot=slots[n];if(!slot||!same(slot.deps,deps))slots[n]={value:fn(),deps};return slots[n].value},
    useRef(value:unknown){const n=cursor++;return slots[n]??(slots[n]={current:value})},
    useState(value:unknown){const n=cursor++;if(!slots[n])slots[n]={value};return[slots[n].value,(next:unknown)=>{slots[n].value=typeof next==="function"?(next as (v:unknown)=>unknown)(slots[n].value):next}]},
    useEffect(fn:()=>unknown,deps:unknown[]){const n=cursor++,slot=slots[n];if(!slot||!same(slot.deps,deps)){slot?.cleanup?.();const next:any={deps};slots[n]=next;pendingEffects.push(()=>{next.cleanup=fn()})}},
  };
  const app={get currentState(){return appState},addEventListener(_name:string,fn:(state:string)=>void){listeners.push(fn);return{remove(){listeners=listeners.filter(item=>item!==fn)}}}};
  const jsx=(type:unknown,props:unknown)=>({type,props:props??{}});
  const modules:Record<string,unknown>={react,"react/jsx-runtime":{jsx,jsxs:jsx,Fragment:"Fragment"},
    "react-native":{AppState:app,Modal:"Modal",Pressable:"Pressable",ScrollView:"ScrollView",Text:"Text",TextInput:"TextInput",View:"View",StyleSheet:{create:(v:unknown)=>v}},
    "expo-screen-capture":{preventScreenCaptureAsync:()=>capture.promise,allowScreenCaptureAsync:(key:string)=>{allowed.push(key);return Promise.resolve()}},
    "../i18n/mnemonicCopy":{mnemonicCopy},"../i18n/recoveryScope":{recoveryScope},"../i18n/i18n":{isRTL:(locale:string)=>locale==="ar"},"../security/operationLifecycle":{RECOVERY_DISPLAY_MS:60000},
    "../security/mnemonicAccount":{importMobileMnemonic:({phrase}:{phrase:string},guard:()=>void)=>{guard();if(phrase!=="public fixture")throw Error("invalid");return{phrase}}}};
  const mod:{exports:any}={exports:{}};
  new Function("require","module","exports","setTimeout","clearTimeout",code)((id:string)=>{if(!Object.hasOwn(modules,id))throw Error("Unexpected module");return modules[id]},mod,mod.exports,(fn:()=>void)=>(timers.push(fn),fn),()=>{});
  const props={visible:true,mode,locale,accountBinding:"synthetic",operationRevision:1,assertCurrent:()=>{if(!current)throw Error("expired")},
    ...(mode==="view"?{phrase:"public fixture"}:{backup:{phrase:"public fixture"}}),
    onImport:async(_material:unknown,guard:()=>void)=>{imports++;await importing.promise;guard()},onConfirmBackup:async(_material:unknown,guard:()=>void)=>{confirms++;guard()},onClose:()=>{closes++}};
  const render=()=>{cursor=0;const tree=mod.exports.MnemonicAccountModal(props);for(const run of pendingEffects.splice(0))run();return tree};
  const all=(node:any):any[]=>{if(!node||typeof node!=="object")return[];const children=node.props?.children;return[node,...(Array.isArray(children)?children:[children]).flatMap(all)]};
  const find=(tree:any,type:string)=>{const value=all(tree).find(item=>item.type===type);assert.ok(value,`missing ${type}`);return value};
  return{render,find,all,capture,allowed,importing,background(){appState="background";for(const listener of [...listeners])listener("background")},invalidate(){current=false},timer(){timers[0]!()},get closes(){return closes},get imports(){return imports},get confirms(){return confirms}};
}
test("backup waits for screen protection and closes on background",async()=>{
  const f=fixture();let tree=f.render();assert.ok(!JSON.stringify(tree).includes("public fixture"));f.capture.resolve();await Promise.resolve();tree=f.render();
  assert.ok(JSON.stringify(tree).includes("public fixture"));f.background();tree=f.render();assert.ok(!JSON.stringify(tree).includes("public fixture"));assert.equal(f.closes,1);
});
test("failed screen protection never shows backup material",async()=>{
  const f=fixture();f.render();f.capture.reject(Error("denied"));await Promise.resolve();await Promise.resolve();const tree=f.render();
  assert.ok(!JSON.stringify(tree).includes("public fixture"));assert.ok(JSON.stringify(tree).includes("Screen protection is unavailable"));
});
test("import is single flight and late completion after close cannot reopen",async()=>{
  const f=fixture("import");f.render();f.capture.resolve();await Promise.resolve();let tree=f.render();f.find(tree,"TextInput").props.onChangeText("public fixture");tree=f.render();
  const buttons=f.all(tree).filter(item=>item.type==="Pressable");buttons[0].props.onPress();buttons[0].props.onPress();assert.equal(f.imports,1);
  buttons[1].props.onPress();assert.equal(f.closes,1);f.importing.resolve();await Promise.resolve();await Promise.resolve();assert.equal(f.closes,1);
});
test("backup callback completion alone does not claim persistence or close",async()=>{
  const f=fixture();f.render();f.capture.resolve();await Promise.resolve();let tree=f.render();f.find(tree,"TextInput").props.onChangeText("public fixture");tree=f.render();
  f.all(tree).filter(item=>item.type==="Pressable")[0].props.onPress();await Promise.resolve();await Promise.resolve();assert.equal(f.confirms,1);assert.equal(f.closes,0);
  assert.ok(JSON.stringify(f.render()).includes("close this view to check its status"));
});
test("late protection completion after closing never reveals material",async()=>{
  const f=fixture();let tree=f.render();f.find(tree,"Pressable").props.onPress();assert.equal(f.closes,1);f.capture.resolve();await Promise.resolve();await Promise.resolve();tree=f.render();
  assert.ok(!JSON.stringify(tree).includes("public fixture"));assert.equal(f.allowed.length,1);
});
test("expired parent context cannot hand recovery input to its owner",async()=>{
  const f=fixture("import");f.render();f.capture.resolve();await Promise.resolve();let tree=f.render();f.find(tree,"TextInput").props.onChangeText("public fixture");tree=f.render();
  f.invalidate();f.find(tree,"Pressable").props.onPress();await Promise.resolve();assert.equal(f.imports,0);assert.equal(f.closes,0);
});
test("time expiry closes the recovery view",async()=>{
  const f=fixture();f.render();f.capture.resolve();await Promise.resolve();f.render();f.timer();assert.equal(f.closes,1);assert.ok(!JSON.stringify(f.render()).includes("public fixture"));
});
test("viewing an existing phrase has no text field, confirm or save action in any locale",async()=>{
  for(const locale of SUPPORTED_LOCALES){
    const f=fixture("view",locale),copy=mnemonicCopy(locale),guide=recoveryScope(locale);
    assert.doesNotMatch(JSON.stringify(f.render()),/public fixture/);
    f.capture.resolve();await Promise.resolve();
    const ui=f.render(),nodes=f.all(ui),buttons=nodes.filter(n=>n.type==="Pressable");
    assert.equal(ui.props.animationType,"none");
    assert.equal(nodes.some(n=>n.type==="TextInput"),false);
    assert.equal(buttons.length,1);assert.equal(buttons[0].props.accessibilityLabel,copy.close);
    assert.ok(nodes.some(n=>n.props.accessibilityRole==="header"&&n.props.children===guide.phraseTitle));
    assert.ok(nodes.some(n=>n.props.children===guide.readOnly));assert.ok(nodes.some(n=>n.props.children===guide.limit));
    const phrase=nodes.find(n=>n.props.children==="public fixture");
    assert.equal(phrase.props.selectable,false);assert.equal(phrase.props.accessibilityLabel,copy.phrase);
    assert.equal(phrase.props.style.writingDirection,"ltr");
    for(const n of nodes)assert.doesNotMatch(n.props.accessibilityLabel??"",/public fixture/);
    buttons[0].props.onPress();ui.props.onRequestClose();f.timer();
    assert.equal(f.closes,1);assert.equal(f.confirms,0);assert.equal(f.imports,0);
    assert.doesNotMatch(JSON.stringify(f.render()),/public fixture/);
  }
});
test("read-only material stays hidden on lost parent lease, late protection, dismissal and timeout",async()=>{
  for(const reason of ["lock","lockBeforeReady","denied","background","back","expiry"]){
    const f=fixture("view","zh-Hans"),initial=f.render();
    if(reason==="lockBeforeReady")f.invalidate();
    if(reason==="denied")f.capture.reject(Error("denied"));else f.capture.resolve();
    await Promise.resolve();await Promise.resolve();
    if(reason!=="lockBeforeReady"&&reason!=="denied")assert.match(JSON.stringify(f.render()),/public fixture/);
    if(reason==="lock")f.invalidate();
    if(reason==="expiry")f.timer();
    if(reason==="background")f.background();
    if(reason==="back")initial.props.onRequestClose();
    const closed=f.render();
    assert.doesNotMatch(JSON.stringify(closed),/public fixture|确认备份并保存/);
    closed.props.onRequestClose();assert.equal(f.closes,1);
    assert.equal(f.confirms,0);assert.equal(f.imports,0);
  }
});
test("Traditional Chinese recovery view preserves the safety and passphrase warnings",async()=>{
  const backup=fixture("backup","zh-Hant");backup.render();backup.capture.resolve();await Promise.resolve();const b=JSON.stringify(backup.render());
  assert.ok(b.includes("儲存前先備份"));assert.ok(b.includes("切勿提供給客服、AI 或網站"));assert.ok(b.includes("60 秒"));
  const imported=fixture("import","zh-Hant");imported.render();imported.capture.resolve();await Promise.resolve();const i=JSON.stringify(imported.render());
  assert.ok(i.includes("匯入復原詞組"));assert.ok(i.includes("不支援附加密碼"));assert.ok(i.includes("復原詞組"));
});
test("every supported locale supplies every recovery label and safety warning",()=>{
  const keys=Object.keys(mnemonicCopy("en")).sort();
  for(const locale of SUPPORTED_LOCALES){
    const copy=mnemonicCopy(locale);
    assert.deepEqual(Object.keys(copy).sort(),keys,locale);
    for(const value of Object.values(copy))assert.ok(typeof value==="string"&&value.trim().length>0,locale);
    if(locale!=="en")assert.notEqual(copy.importBody,mnemonicCopy("en").importBody,locale);
  }
});
test("Arabic guidance is right-to-left while the English recovery phrase stays left-to-right",async()=>{
  const f=fixture("backup","ar");f.render();f.capture.resolve();await Promise.resolve();const tree=f.render();
  const nodes=f.all(tree),sheet=nodes.find(node=>node.type==="ScrollView"),phrase=nodes.find(node=>node.type==="Text"&&node.props.children==="public fixture");
  assert.equal(sheet.props.contentContainerStyle[1].direction,"rtl");
  assert.equal(nodes.find(node=>node.type==="Text"&&node.props.children===mnemonicCopy("ar").backupBody).props.style[1].writingDirection,"rtl");
  assert.equal(phrase.props.style.writingDirection,"ltr");
  assert.equal(f.find(tree,"TextInput").props.style.writingDirection,"ltr");
});
