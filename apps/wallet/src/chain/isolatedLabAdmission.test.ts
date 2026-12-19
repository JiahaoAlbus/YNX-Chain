import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {admitIsolatedLab,phoneLabNotice} from './isolatedLabAdmission';
import {isolatedLabCopy} from '../i18n/isolatedLabCopy';

const phone={platform:'android',applicationId:'com.ynxweb4.wallet',versionName:'1.0.61-testnet-preview-device-lab',versionCode:'67',buildType:'deviceLab',transport:'tlsPhoneLab'};
test('phone read admission needs every exact native build field and its own dedicated transport',()=>{
  assert.equal(admitIsolatedLab(phone),'phone');
  for(const patch of [{platform:'ios'},{applicationId:'com.ynxweb4.wallet.observer'},{versionName:'1.0.56-testnet-preview-device-lab'},
    {versionName:'1.0.57-testnet-preview-custody-lab'},{versionCode:'66'},{versionCode:'63'},{versionCode:67},{versionCode:undefined},{buildType:'release'},{buildType:'custodyLab'},{buildType:undefined},
    ...['tlsLab','tlsDevice','tlsUnavailable','direct','observer',undefined].map(transport=>({transport}))])assert.equal(admitIsolatedLab({...phone,...patch}),null,JSON.stringify(patch));
});
test('Build66 emulator pair remains usable and can never consume the phone transport',()=>{
  const emulator={...phone,versionName:'1.0.60-testnet-preview-custody-lab',versionCode:'66',buildType:undefined,transport:'tlsLab'};
  assert.equal(admitIsolatedLab(emulator),'emulator');assert.equal(admitIsolatedLab({...emulator,buildType:'custodyLab'}),'emulator');
  for(const patch of [{versionName:'1.0.55-testnet-preview-custody-lab'},{versionCode:'62'},{versionCode:'67'},{versionCode:undefined},{versionCode:66},{buildType:'deviceLab'},{transport:'tlsPhoneLab'},{transport:'tlsDevice'}])assert.equal(admitIsolatedLab({...emulator,...patch}),null);
});
const app=readFileSync(new URL('../../App.tsx',import.meta.url),'utf8');
const declarations=app.slice(app.indexOf('const observerQA='),app.indexOf('function WalletApp('));
const code=ts.transpileModule(declarations,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
function actualFlags(version:string|null,buildType?:string){
  let registeredReads=0;
  const context={Platform:{OS:'android'},walletApplicationId:'com.ynxweb4.wallet',nativeApplicationVersion:version,nativeBuildVersion:'67',
    NativeModules:{YNXIsolatedLedger:{buildType,transport:'tlsPhoneLab'}},admitIsolatedLab,selectedTransferNetwork:()=>{registeredReads++;return 'registered'}};
  const result=new Function(...Object.keys(context),code+'\nreturn {custodyLab,deviceLab,isolatedLab,offlineQA,network:registeredNetwork()};')(...Object.values(context));
  return{...result,registeredReads};
}
test('actual App classifies device and stale device builds as offline and never reads a sending network',()=>{
  for(const version of ['1.0.61-testnet-preview-device-lab','1.0.56-testnet-preview-device-lab','1.0.58-testnet-preview-device-lab']){
    const flags=actualFlags(version);assert.equal(flags.deviceLab,true);assert.equal(flags.offlineQA,true);assert.equal(flags.network,null);assert.equal(flags.registeredReads,0);
  }
  for(const version of [null,'1.0.57-testnet-preview-custody']){
    const flags=actualFlags(version,'deviceLab');assert.equal(flags.offlineQA,true);assert.equal(flags.network,null);assert.equal(flags.registeredReads,0);
  }
  const release=actualFlags('1.0.57-testnet-preview-custody');assert.equal(release.network,'registered');assert.equal(release.registeredReads,1);
});
test('short bilingual copy explains active balance checks and the local-network restriction',()=>{
  for(const locale of ['en','zh-Hans']){
    assert.ok(isolatedLabCopy(locale,'review'));assert.ok(isolatedLabCopy(locale,'help'));assert.ok(phoneLabNotice(locale));
  }
  assert.match(isolatedLabCopy('zh-Hans','review'),/核对转账/);assert.match(isolatedLabCopy('en','help'),/No signing or sending/);
  assert.match(phoneLabNotice('en'),/only on the configured local network/);assert.match(phoneLabNotice('zh-Hans'),/离开该网络后不可用/);
});

test('actual lab device-check handler uses passive inspection and cannot offer enrollment even if setup advertises it',async()=>{
  const body=app.slice(app.indexOf('function DeviceApprovalCheck('),app.indexOf('function EmptyWallet('));
  const compiled=ts.transpileModule(body,{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
  let inspections=0,setupCalls=0,requests=0;
  const alerts:unknown[][]=[];
  const context={isolatedLab:true,custodyPreview:true,
    NativeModules:{YNXApprovalInspection:{inspectDevice:async()=>{inspections++;return{}}},YNXApprovalSetup:{available:true,inspectDevice:async()=>{setupCalls++;return{}},openRequest:async()=>{requests++}}},
    useState:()=>[false,()=>{}],useRef:()=>({current:0}),useEffect:()=>{},AppState:{currentState:'active'},
    explainInstallation:()=> 'public install facts',explainDeviceCheck:()=> 'passive device check',canOfferInstallationRequest:()=>true,
    Alert:{alert:(...args:unknown[])=>alerts.push(args)},SecondaryButton:'button',React:{createElement:(_type:unknown,props:any)=>props}};
  const fn=new Function(...Object.keys(context),compiled+'\nreturn DeviceApprovalCheck;')(...Object.values(context));
  const button=fn({locale:'en',firstLaunch:true});assert.equal(inspections,0);button.onPress();await Promise.resolve();await Promise.resolve();
  assert.equal(inspections,1);assert.equal(setupCalls,0);assert.equal(requests,0);assert.equal(alerts.length,1);
  assert.doesNotMatch(JSON.stringify(alerts),/Device request/);
});

test('two new lab builds stay aligned with actual Gradle and native pins while release identity/version is unchanged',()=>{
  const read=(path:string)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
  const gradle=read('android/app/build.gradle');
  assert.match(gradle,/variant\.buildType\.name == "deviceLab"[^]*?output\.versionCodeOverride = 67[^]*?output\.versionNameOverride = "1\.0\.61-testnet-preview-device-lab"/);
  assert.match(gradle,/variant\.buildType\.name == "custodyLab"[^]*?output\.versionCodeOverride = 66[^]*?output\.versionNameOverride = "1\.0\.60-testnet-preview-custody-lab"/);
  assert.match(gradle,/variant\.buildType\.name == "release"[^]*?output\.versionCodeOverride = 60[^]*?output\.versionNameOverride = "1\.0\.54-testnet-preview-custody"/);
  for(const path of ['android/app/src/custodyLab/java/com/ynxweb4/wallet/CustodyPackages.kt','scripts/direct-device-1219/java/LabTransport.kt']){
    const native=read(path);assert.match(native,/BuildConfig\.VERSION_CODE == 67/);assert.match(native,/BuildConfig\.VERSION_NAME == "1\.0\.61-testnet-preview-device-lab"/);
  }
  assert.equal(admitIsolatedLab({...phone,versionName:'1.0.57-testnet-preview-device-lab',versionCode:'63'}),null);
  assert.equal(admitIsolatedLab({...phone,versionName:'1.0.56-testnet-preview-custody-lab',versionCode:'62',buildType:'custodyLab',transport:'tlsLab'}),null);
});

test('installed64/65 original pairs and mixed-generation codes are explicitly refused by the66/67 bundle',()=>{
  const oldPhone={...phone,versionName:'1.0.59-testnet-preview-device-lab',versionCode:'65'};
  const oldEmulator={...phone,versionName:'1.0.58-testnet-preview-custody-lab',versionCode:'64',buildType:'custodyLab',transport:'tlsLab'};
  for(const old of [oldPhone,oldEmulator,{...phone,versionCode:'65'},
    {...oldEmulator,versionName:'1.0.60-testnet-preview-custody-lab'},
    {...oldPhone,versionCode:'67'}, {...oldEmulator,versionCode:'66'}])assert.equal(admitIsolatedLab(old),null);
});
