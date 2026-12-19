import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import ts from "typescript";
import {labCopy,labFreshness} from "./i18n/ledgerLabCopy";
import {admitIsolatedLab,phoneLabNotice} from "./chain/isolatedLabAdmission";

const read=(path:string)=>readFileSync(new URL("../"+path,import.meta.url),"utf8");

function render(transport:string|undefined,state:unknown="idle",nativeApplicationVersion?:string,buildType?:string,versionCode=nativeApplicationVersion?.endsWith("custody-lab")?"86":"87"){
  const source=read("App.tsx");
  const component=source.slice(source.indexOf("function LedgerObservation("),source.indexOf("function NativeCustodyStatus("));
  const compiled=ts.transpileModule(component,{fileName:"App.tsx",compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React,
  }}).outputText;
  const bridge=transport===undefined?undefined:{transport};
  const readMode=()=>admitIsolatedLab({platform:"android",applicationId:"com.ynxweb4.wallet",versionName:nativeApplicationVersion,versionCode,buildType,transport});
  const view=typeof state==="object"?{value:state,account:"public",generation:1,bridge,transport,mode:readMode(),window:{remaining:()=>25_000}}:state;
  let stateIndex=0;
  const scope={
    observerQA:nativeApplicationVersion===undefined,custodyLab:nativeApplicationVersion?.endsWith("custody-lab"),isolatedLab:nativeApplicationVersion!==undefined,deviceLab:nativeApplicationVersion?.endsWith("device-lab"),nativeApplicationVersion,phoneLabNotice,
    readIsolatedLabMode:readMode,NativeModules:{YNXIsolatedLedger:bridge},labCopy,labFreshness,AppState:{currentState:"active"},
    useWalletOperations:()=>({capture:()=>1,selectedAccount:()=>"public",isUnlocked:()=>true,isActive:()=>true}),
    useOperationScope:()=>({}),useState:(initial:unknown)=>[stateIndex++===0?view:initial,()=>{}],
    useEffect:()=>{},useRef:()=>({current:true}),
    View:"View",Text:"Text",SecondaryButton:"button",styles:{},
    React:{Fragment:"fragment",createElement:(type:string,props:unknown,...children:unknown[])=>({type,props,children})},
  };
  const componentFn=new Function(...Object.keys(scope),compiled+"\nreturn LedgerObservation;")(...Object.values(scope));
  return JSON.stringify(componentFn({account:"public",locale:"en"}));
}

test("unreviewed or missing transport hides the account read action and any prior result",()=>{
  for(const transport of [undefined,"tlsUnavailable","other"]){
    const view=render(transport,{balance:"6789",nonce:"9",height:"23"});
    assert.match(view,/No approved ledger/);
    assert.doesNotMatch(view,/6789|button|certificate verified/);
  }
});

test("secure observation states distinguish a verified response from a rejection and allow explicit refresh",()=>{
  for(const transport of ["tlsLab","tlsDevice"]){
    assert.match(render(transport),/Read balance and nonce/);
    assert.match(render(transport,{balance:"23",nonce:"1",height:"42"}),/HTTPS certificate verified/);
    const denied=render(transport,"tlsRejected");
    assert.match(denied,/Could not verify the ledger certificate/);
    assert.match(denied,/Refresh observation/);
    assert.doesNotMatch(denied,/certificate verified/);
  }
  for(const old of ["direct","observer"])assert.doesNotMatch(render(old,{absent:true,height:"3"}),/HTTPS/);
});

test("lab certificate admission requires a precommitted original DER leaf",async()=>{
  const {emulatorTLS}=await import(new URL("../scripts/prepare-direct-ledger.mjs",import.meta.url).href);
  const bad=Buffer.from("not a certificate");
  assert.throws(()=>emulatorTLS(bad,"0".repeat(64)),/Unexpected lab certificate/);
  assert.throws(()=>emulatorTLS(bad,createHash("sha256").update(bad).digest("hex")));
});

test("secure build does not enroll a device from the lab or allow arbitrary redirects and cleartext",()=>{
  const transport=read("android/app/src/secure/java/com/ynxweb4/wallet/LabTransport.kt");
  assert.match(transport,/private val reviewedDevice: DeviceRow\? = null/);
  assert.match(transport,/if \(!emulator\) checkNotNull\(reviewedDevice\)/);
  assert.match(transport,/endpointIdentificationAlgorithm = "HTTPS"[^]*startHandshake\(\)[^]*observed != row.spki[^]*exchange\(row.pins/);
  assert.doesNotMatch(transport,/URL\(|getByName\(|LocalSocket|ReactMethod|Intent\(/);
  const config=read("android/app/src/secure/res/xml/ledger_network.xml");
  assert.doesNotMatch(config,/cleartextTrafficPermitted="true"|src="user"/);
  const manifest=read("android/app/src/secure/AndroidManifest.xml");
  assert.match(manifest,/android:allowBackup="false"/);
  assert.doesNotMatch(manifest,/BROWSABLE|VIEW/);
});

test("custody lab requires both the matching installed version and its dedicated HTTPS transport",()=>{
  const current="1.0.80-testnet-preview-custody-lab";
  assert.match(render("tlsLab","idle",current),/Read balance and nonce/);
  for(const [transport,version] of [["tlsLab","1.0.55-testnet-preview-custody-lab"],["tlsLab","1.0.37-testnet-preview-custody-lab"],
    ...["tlsDevice","tlsUnavailable","direct","observer",undefined].map(t=>[t,current])] as const){
    const result=render(transport,{balance:"6789",nonce:"9",height:"13"},version);
    assert.match(result,/No approved ledger/);
    assert.doesNotMatch(result,/6789|button|certificate verified/);
  }
});

test('phone observation requires the current deviceLab build and tlsPhoneLab with no emulator or public fallback',()=>{
  const version='1.0.81-testnet-preview-device-lab';
  assert.match(render('tlsPhoneLab','idle',version,'deviceLab','87'),/Read balance and nonce/);
  assert.match(render('tlsPhoneLab','idle',version,'deviceLab','87'),/configured local network/);
  for(const [transport,buildType,code] of [['tlsLab','deviceLab','87'],['tlsDevice','deviceLab','87'],['tlsPhoneLab','custodyLab','87'],['tlsPhoneLab',undefined,'87'],['tlsPhoneLab','deviceLab','86']] as const){
    const result=render(transport,{balance:'6789',nonce:'9',height:'13'},version,buildType,code);
    assert.match(result,/No approved ledger/);assert.doesNotMatch(result,/6789|button|certificate verified/);
  }
});

test('the previous 74–85 pairs cannot display a supplied balance or request a new read',()=>{
  for(const [transport,version,buildType,code] of [
    ['tlsLab','1.0.68-testnet-preview-custody-lab','custodyLab','74'],
    ['tlsPhoneLab','1.0.69-testnet-preview-device-lab','deviceLab','75'],
    ['tlsLab','1.0.70-testnet-preview-custody-lab','custodyLab','76'],
    ['tlsPhoneLab','1.0.71-testnet-preview-device-lab','deviceLab','77'],
    ['tlsLab','1.0.72-testnet-preview-custody-lab','custodyLab','78'],
    ['tlsPhoneLab','1.0.73-testnet-preview-device-lab','deviceLab','79'],
    ['tlsLab','1.0.74-testnet-preview-custody-lab','custodyLab','80'],
    ['tlsPhoneLab','1.0.75-testnet-preview-device-lab','deviceLab','81'],
    ['tlsLab','1.0.76-testnet-preview-custody-lab','custodyLab','82'],
    ['tlsPhoneLab','1.0.77-testnet-preview-device-lab','deviceLab','83'],
    ['tlsLab','1.0.78-testnet-preview-custody-lab','custodyLab','84'],
    ['tlsPhoneLab','1.0.79-testnet-preview-device-lab','deviceLab','85']
  ] as const){
    const result=render(transport,{balance:'6789',nonce:'9',height:'13'},version,buildType,code);
    assert.match(result,/No approved ledger/);
    assert.doesNotMatch(result,/6789|button|certificate verified/);
  }
});
