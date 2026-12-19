import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import ts from "typescript";
import {labCopy} from "./i18n/ledgerLabCopy";
import {admitIsolatedLab,phoneLabNotice} from "./chain/isolatedLabAdmission";

const read=(path:string)=>readFileSync(new URL("../"+path,import.meta.url),"utf8");

function render(transport:string|undefined,state:unknown="idle",nativeApplicationVersion?:string,buildType?:string,versionCode=nativeApplicationVersion?.endsWith("custody-lab")?"66":"67"){
  const source=read("App.tsx");
  const component=source.slice(source.indexOf("function LedgerObservation("),source.indexOf("function NativeCustodyStatus("));
  const compiled=ts.transpileModule(component,{fileName:"App.tsx",compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React,
  }}).outputText;
  const scope={
    observerQA:nativeApplicationVersion===undefined,custodyLab:nativeApplicationVersion?.endsWith("custody-lab"),isolatedLab:nativeApplicationVersion!==undefined,deviceLab:nativeApplicationVersion?.endsWith("device-lab"),nativeApplicationVersion,phoneLabNotice,
    readIsolatedLabMode:()=>admitIsolatedLab({platform:"android",applicationId:"com.ynxweb4.wallet",versionName:nativeApplicationVersion,versionCode,buildType,transport}),
    NativeModules:{YNXIsolatedLedger:transport===undefined?undefined:{transport}},labCopy,
    useWalletOperations:()=>({}),useOperationScope:()=>({}),useState:()=>[state,()=>{}],
    useEffect:()=>{},useRef:()=>({current:false}),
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
  const current="1.0.60-testnet-preview-custody-lab";
  assert.match(render("tlsLab","idle",current),/Read balance and nonce/);
  for(const [transport,version] of [["tlsLab","1.0.55-testnet-preview-custody-lab"],["tlsLab","1.0.37-testnet-preview-custody-lab"],
    ...["tlsDevice","tlsUnavailable","direct","observer",undefined].map(t=>[t,current])] as const){
    const result=render(transport,{balance:"6789",nonce:"9",height:"13"},version);
    assert.match(result,/No approved ledger/);
    assert.doesNotMatch(result,/6789|button|certificate verified/);
  }
});

test('phone observation requires Build67 deviceLab and tlsPhoneLab with no emulator or public fallback',()=>{
  const version='1.0.61-testnet-preview-device-lab';
  assert.match(render('tlsPhoneLab','idle',version,'deviceLab','67'),/Read balance and nonce/);
  assert.match(render('tlsPhoneLab','idle',version,'deviceLab','67'),/configured local network/);
  for(const [transport,buildType,code] of [['tlsLab','deviceLab','67'],['tlsDevice','deviceLab','67'],['tlsPhoneLab','custodyLab','67'],['tlsPhoneLab',undefined,'67'],['tlsPhoneLab','deviceLab','66']] as const){
    const result=render(transport,{balance:'6789',nonce:'9',height:'13'},version,buildType,code);
    assert.match(result,/No approved ledger/);assert.doesNotMatch(result,/6789|button|certificate verified/);
  }
});
