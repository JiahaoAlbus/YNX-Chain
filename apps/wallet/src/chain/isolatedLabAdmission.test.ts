import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {admitIsolatedLab,phoneLabNotice} from './isolatedLabAdmission';
import {isolatedLabCopy} from '../i18n/isolatedLabCopy';
import {explainDeviceCheck,explainInstallation,canOfferInstallationRequest} from '../i18n/approvalReadiness';
import {WalletOperationLifecycle} from '../security/operationLifecycle';

const phone={platform:'android',applicationId:'com.ynxweb4.wallet',versionName:'1.0.81-testnet-preview-device-lab',versionCode:'87',buildType:'deviceLab',transport:'tlsPhoneLab'};
test('phone read admission needs every exact native build field and its own dedicated transport',()=>{
  assert.equal(admitIsolatedLab(phone),'phone');
  for(const patch of [{platform:'ios'},{applicationId:'com.ynxweb4.wallet.observer'},{versionName:'1.0.56-testnet-preview-device-lab'},
    {versionName:'1.0.57-testnet-preview-custody-lab'},{versionCode:'86'},{versionCode:'63'},{versionCode:87},{versionCode:undefined},{buildType:'release'},{buildType:'custodyLab'},{buildType:undefined},
    ...['tlsLab','tlsDevice','tlsUnavailable','direct','observer',undefined].map(transport=>({transport}))])assert.equal(admitIsolatedLab({...phone,...patch}),null,JSON.stringify(patch));
});
test('Current custodyLab emulator pair remains usable and can never consume the phone transport',()=>{
  const emulator={...phone,versionName:'1.0.80-testnet-preview-custody-lab',versionCode:'86',buildType:undefined,transport:'tlsLab'};
  assert.equal(admitIsolatedLab(emulator),'emulator');assert.equal(admitIsolatedLab({...emulator,buildType:'custodyLab'}),'emulator');
  for(const patch of [{versionName:'1.0.55-testnet-preview-custody-lab'},{versionCode:'62'},{versionCode:'87'},{versionCode:undefined},{versionCode:86},{buildType:'deviceLab'},{transport:'tlsPhoneLab'},{transport:'tlsDevice'}])assert.equal(admitIsolatedLab({...emulator,...patch}),null);
});
const app=readFileSync(new URL('../../App.tsx',import.meta.url),'utf8');
const declarations=app.slice(app.indexOf('const observerQA='),app.indexOf('function WalletApp('));
const code=ts.transpileModule(declarations,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
function actualFlags(version:string|null,buildType?:string){
  let registeredReads=0;
  const context={Platform:{OS:'android'},walletApplicationId:'com.ynxweb4.wallet',nativeApplicationVersion:version,nativeBuildVersion:'87',
    NativeModules:{YNXIsolatedLedger:{buildType,transport:'tlsPhoneLab'}},admitIsolatedLab,selectedTransferNetwork:()=>{registeredReads++;return 'registered'}};
  const result=new Function(...Object.keys(context),code+'\nreturn {custodyLab,deviceLab,isolatedLab,offlineQA,network:registeredNetwork()};')(...Object.values(context));
  return{...result,registeredReads};
}
test('actual App classifies device and stale device builds as offline and never reads a sending network',()=>{
  for(const version of ['1.0.81-testnet-preview-device-lab','1.0.71-testnet-preview-device-lab','1.0.69-testnet-preview-device-lab','1.0.61-testnet-preview-device-lab','1.0.56-testnet-preview-device-lab','1.0.58-testnet-preview-device-lab']){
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
    useState:()=>[false,()=>{}],useRef:(current:unknown)=>({current}),useEffect:()=>{},useMemo:(fn:()=>unknown)=>fn(),AppState:{currentState:'active'},
    explainInstallation:()=> 'public install facts',explainDeviceCheck:()=> 'passive device check',canOfferInstallationRequest:()=>true,
    Alert:{alert:(...args:unknown[])=>alerts.push(args)},SecondaryButton:'button',React:{createElement:(_type:unknown,props:any)=>props}};
  const fn=new Function(...Object.keys(context),compiled+'\nreturn DeviceApprovalCheck;')(...Object.values(context));
  const button=fn({locale:'en',firstLaunch:true});assert.equal(inspections,0);button.onPress();await Promise.resolve();await Promise.resolve();
  assert.equal(inspections,1);assert.equal(setupCalls,0);assert.equal(requests,0);assert.equal(alerts.length,1);
  assert.doesNotMatch(JSON.stringify(alerts),/Device request/);
});

test('locked device check is passive on both labs and release, and expires on busy, blur or unmount',async()=>{
  const body=app.slice(app.indexOf('function DeviceApprovalCheck('),app.indexOf('function EmptyWallet('));
  const code=ts.transpileModule(body,{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
  for(const lab of ['deviceLab','custodyLab','release']){
    let finish!:(value:unknown)=>void,reads=0,cursor=0;
    const alerts:unknown[][]=[],slots:any[]=[],listeners=new Map<string,(state?:string)=>void>();
    const setup={available:true,openRequest:()=>assert.fail('locked request'),open:()=>assert.fail('locked setup'),
      inspectDevice:()=>{reads++;return new Promise(ok=>{finish=ok})}};
    const context={isolatedLab:lab!=='release',custodyPreview:true,
      NativeModules:lab==='release'?{YNXApprovalSetup:setup}:{YNXApprovalInspection:setup},
      useMemo:(fn:()=>unknown,deps:unknown[])=>{const i=cursor++,key=JSON.stringify(deps);
        if(slots[i]?.key!==key)slots[i]={key,value:fn()};return slots[i].value},
      useRef:(current:unknown)=>slots[cursor++]??(slots[cursor-1]={current}),
      useState:()=>[false,()=>{}],useEffect:(effect:()=>()=>void)=>{const i=cursor++;slots[i]?.cleanup();slots[i]={cleanup:effect()}},
      AppState:{currentState:'active',addEventListener:(name:string,fn:()=>void)=>{
        listeners.set(name,fn);return {remove:()=>listeners.delete(name)}}},
      explainDeviceCheck,explainInstallation:()=>assert.fail('locked package details'),
      canOfferInstallationRequest:()=>assert.fail('locked request admission'),
      Alert:{alert:(...args:unknown[])=>alerts.push(args)},SecondaryButton:'button',React:{createElement:(_:unknown,p:unknown)=>p}};
    const fn=new Function(...Object.keys(context),code+'\nreturn DeviceApprovalCheck;')(...Object.values(context));
    const render=(busy=false)=>{cursor=0;return fn({locale:'en',locked:true,busy,firstLaunch:true})};
    const finishRead=async()=>{finish({api:36,lock:'yes',strong:'enrolled',confirmation:'yes',strongBox:'no',issuer:'present',
      enrollmentRecords:'present',minimum:2});await new Promise(ok=>setImmediate(ok))};
    const blocked=render(true);assert.equal(blocked.disabled,true);blocked.onPress();assert.equal(reads,0);
    const stale=render();stale.onPress();stale.onPress();assert.equal(reads,1);
    render(true);const live=render();await finishRead();stale.onPress();assert.equal(reads,1);
    live.onPress();listeners.get('blur')!();await finishRead();assert.equal(alerts.length,0);
    live.onPress();await finishRead();assert.equal(alerts.length,1);
    const [notice]=alerts;assert.ok(notice);
    assert.match(String(notice[1]),/Level 2 · Preliminary checks met/);
    assert.match(String(notice[1]),/Level 3 · Requirements not met/);
    assert.doesNotMatch(String(notice[1]),/Local enrollment files|issuer/i);
    assert.equal(notice[2],undefined);
    live.onPress();for(const slot of slots)slot?.cleanup?.();await finishRead();
    assert.equal(alerts.length,1);assert.equal(listeners.size,0);
  }
});

// Invoke the installed source's JS handoff handlers only. No native Activity,
// request bytes, issuer, account data, device credentials or permission are used.
function approvalEntry(firstLaunch:boolean,options:{busy?:boolean;lab?:boolean;available?:boolean}={}){
  const body=app.slice(app.indexOf('function DeviceApprovalCheck('),app.indexOf('function EmptyWallet('));
  const code=ts.transpileModule(body,{fileName:'App.tsx',compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}}).outputText;
  const operations=new WalletOperationLifecycle();
  const account=firstLaunch?undefined:'local-view-a';
  if(account){
    operations.setAccount(account);
    const lease=operations.scope().begin({requireUnlocked:false});
    operations.unlock(lease);lease.finish();
  }
  const alerts:any[][]=[],launches:string[]=[],listeners=new Map<string,(state:string)=>void>();
  let done!:(value?:void)=>void,fail!:(reason:Error)=>void,cleanup!:()=>void,checks=0;
  const launch=(mode:string)=>{launches.push(mode);return new Promise<void>((yes,no)=>{done=yes;fail=no})};
  const setup={available:options.available!==false,open:()=>launch('account'),openRequest:()=>launch('request'),
    inspectDevice:async()=>{checks++;return{api:36,minimum:2,build:'86',appSigner:'12'.repeat(32),issuerFingerprint:'34'.repeat(32),
      issuer:'present',lock:'yes',strong:'enrolled',confirmation:firstLaunch?'yes':'no',enrollmentRecords:'present'}}};
  const scope={isolatedLab:!!options.lab,custodyPreview:true,explainDeviceCheck,explainInstallation,canOfferInstallationRequest,
    NativeModules:{YNXApprovalSetup:setup,YNXApprovalInspection:setup},useMemo:(fn:()=>unknown)=>fn(),useRef:(current:unknown)=>({current}),
    useState:()=>[null,()=>{}],useEffect:(fn:()=>()=>void)=>{cleanup=fn()},
    AppState:{currentState:'active',addEventListener:(name:string,fn:(state:string)=>void)=>{
      listeners.set(name,fn);return {remove:()=>listeners.delete(name)}}},
    Alert:{alert:(...args:unknown[])=>alerts.push(args)},SecondaryButton:'button',
    React:{Fragment:'fragment',createElement:(type:string,props:unknown,...children:unknown[])=>type==='fragment'?children:[props]}};
  const component=new Function(...Object.keys(scope),code+'\nreturn DeviceApprovalCheck;')(...Object.values(scope));
  const buttons=component({locale:'en',firstLaunch,account,operations,busy:options.busy}).flat();
  return {alerts,launches,operations,buttons,checks:()=>checks,close:()=>cleanup(),background:()=>listeners.get('change')!('background'),
    resolve:()=>done(),reject:()=>fail(Error('DO_NOT_DISPLAY'))};
}
const settleApproval=()=>new Promise(ok=>setImmediate(ok));

test('the initial request requires a current deliberate action, consumes one alert and never retries a lost result',async()=>{
  assert.match(app,/<DeviceApprovalCheck locale=\{locale\} firstLaunch busy=\{busy\} operations=\{operations\}/);
  const busy=approvalEntry(true,{busy:true});busy.buttons[0].onPress();assert.equal(busy.checks(),0);
  const page=approvalEntry(true);page.buttons[0].onPress();await settleApproval();
  const action=page.alerts[0]![2].find((a:any)=>a.text==='Device request');
  assert.deepEqual(page.launches,[]);action.onPress();action.onPress();
  assert.deepEqual(page.launches,['request']);
  page.reject();await settleApproval();action.onPress();
  assert.deepEqual(page.launches,['request']);assert.equal(page.alerts.length,2);
  assert.match(page.alerts[1]![1],/status unknown.*Do not reapply/);assert.doesNotMatch(JSON.stringify(page.alerts),/DO_NOT_DISPLAY/);
  page.buttons[0].onPress();await settleApproval();assert.equal(page.checks(),2);
  page.operations.setAccount('another-view');page.alerts[2]![2][0].onPress();
  assert.deepEqual(page.launches,['request']);
});

test('account proof access stays manual, deduplicates a handoff and drops retired results',async()=>{
  assert.match(app,/<DeviceApprovalCheck locale=\{locale\} account=\{selected.account\} operations=\{operations\}/);
  assert.doesNotMatch(app,/NativeModules\.YNXApprovalSetup\.open\(/);
  for(const options of [{lab:true},{available:false}]){
    const blocked=approvalEntry(false,options);assert.equal(blocked.buttons.length,1);
    blocked.buttons[0].onPress();await settleApproval();
    assert.doesNotMatch(JSON.stringify(blocked.alerts),/Check original request|Prepare device approval proof/);
  }
  for(const end of ['lock','switch','background','leave','resolve']){
    const page=approvalEntry(false);page.buttons[0].onPress();await settleApproval();
    assert.match(page.alerts[0]![1],/Check original request/);assert.deepEqual(page.launches,[]);
    const [,proof]=page.buttons;
    proof.onPress();proof.onPress();page.buttons[0].onPress();
    assert.equal(page.checks(),1);assert.deepEqual(page.launches,['account']);
    if(end==='lock')page.operations.lock();
    if(end==='switch'){page.operations.setAccount('local-view-b');page.operations.setAccount('local-view-a')}
    if(end==='background'){page.operations.setAppState('background');page.background()}
    if(end==='leave')page.close();
    if(end==='resolve')page.resolve();else page.reject();
    await settleApproval();proof.onPress();
    assert.deepEqual(page.launches,['account']);assert.equal(page.alerts.length,1);
  }
});

test('lab builds align with Gradle and native pins, reserving later reviewed release codes',()=>{
  const read=(path:string)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
  const gradle=read('android/app/build.gradle');
  assert.match(gradle,/variant\.buildType\.name == "deviceLab"[^]*?output\.versionCodeOverride = 87[^]*?output\.versionNameOverride = "1\.0\.81-testnet-preview-device-lab"/);
  assert.match(gradle,/variant\.buildType\.name == "custodyLab"[^]*?output\.versionCodeOverride = 86[^]*?output\.versionNameOverride = "1\.0\.80-testnet-preview-custody-lab"/);
  assert.match(gradle,/reviewedAndroidBuild\.toLong\(\) <= 79L \|\| reviewedAndroidBuild\.toLong\(\) > 2100000000L/);
  assert.match(gradle,/if \(enrollmentOnly && transactionReview\) \{\s*throw new GradleException/);
  assert.match(gradle,/enrollmentAndroidBuild\.toLong\(\) <= 79L \|\| enrollmentAndroidBuild\.toLong\(\) > 2100000000L/);
  assert.match(gradle,/def releaseApprovalBuild = enrollmentOnly \? enrollmentAndroidBuild : reviewedAndroidBuild/);
  assert.match(gradle,/def releaseApprovalSigner = enrollmentOnly \? enrollmentAndroidSigner : reviewedAndroidSigner/);
  assert.match(gradle,/if \(enrollmentOnly\) \{\s*if \(kind != "release" \|\| build\.toString\(\) != enrollmentAndroidBuild\)[^]*?enrollmentScript\.absolutePath,\s*"preflight"[^]*?enrollmentAndroidBuild, enrollmentAndroidSigner\s*return\s*\}/);
  assert.match(gradle,/def comparison = enrollmentOnly \? enrollmentScript : new File\(projectRoot, "scripts\/android-approval\/signed-package-1219\/release.mjs"\)/);
  assert.match(gradle,/assemble.*install[^]*?dependsOn verifySigned/);
  assert.match(gradle,/bundle.*package.*Bundle[^]*?throw new GradleException\("Signed custody currently qualifies only the inspected original APK"/);
  assert.match(gradle,/variant\.buildType\.name == "release"[^]*?output\.versionCodeOverride = releaseApprovalBuild != null \? releaseApprovalBuild\.toInteger\(\) : 60\s+output\.versionNameOverride = releaseApprovalBuild != null \? "1\.0\.\$\{releaseApprovalBuild\}-testnet-preview-custody" : "1\.0\.54-testnet-preview-custody"/);
  for(const path of ['android/app/src/custodyLab/java/com/ynxweb4/wallet/CustodyPackages.kt','scripts/direct-device-1219/java/LabTransport.kt']){
    const native=read(path);assert.match(native,/BuildConfig\.VERSION_CODE == 87/);assert.match(native,/BuildConfig\.VERSION_NAME == "1\.0\.81-testnet-preview-device-lab"/);
  }
  assert.equal(admitIsolatedLab({...phone,versionName:'1.0.57-testnet-preview-device-lab',versionCode:'63'}),null);
  assert.equal(admitIsolatedLab({...phone,versionName:'1.0.56-testnet-preview-custody-lab',versionCode:'62',buildType:'custodyLab',transport:'tlsLab'}),null);
});

test('86/87 refuse 64–85 and mixed-generation version codes or names',()=>{
  const emulator={...phone,versionName:'1.0.80-testnet-preview-custody-lab',versionCode:'86',buildType:'custodyLab',transport:'tlsLab'};
  for(const [current,versionCode,versionName] of [
    [emulator,'64','1.0.58-testnet-preview-custody-lab'],
    [phone,'65','1.0.59-testnet-preview-device-lab'],
    [emulator,'66','1.0.60-testnet-preview-custody-lab'],
    [phone,'67','1.0.61-testnet-preview-device-lab'],
    [emulator,'68','1.0.62-testnet-preview-custody-lab'],
    [phone,'69','1.0.63-testnet-preview-device-lab'],
    [emulator,'70','1.0.64-testnet-preview-custody-lab'],
    [phone,'71','1.0.65-testnet-preview-device-lab'],
    [emulator,'72','1.0.66-testnet-preview-custody-lab'],
    [phone,'73','1.0.67-testnet-preview-device-lab'],
    [emulator,'74','1.0.68-testnet-preview-custody-lab'],
    [phone,'75','1.0.69-testnet-preview-device-lab'],
    [emulator,'76','1.0.70-testnet-preview-custody-lab'],
    [phone,'77','1.0.71-testnet-preview-device-lab'],
    [emulator,'78','1.0.72-testnet-preview-custody-lab'],
    [phone,'79','1.0.73-testnet-preview-device-lab'],
    [emulator,'80','1.0.74-testnet-preview-custody-lab'],
    [phone,'81','1.0.75-testnet-preview-device-lab'],
    [emulator,'82','1.0.76-testnet-preview-custody-lab'],
    [phone,'83','1.0.77-testnet-preview-device-lab'],
    [emulator,'84','1.0.78-testnet-preview-custody-lab'],
    [phone,'85','1.0.79-testnet-preview-device-lab'],
  ] as const){
    for(const patch of [{versionCode,versionName},{versionCode},{versionName}]){
      assert.equal(admitIsolatedLab({...current,...patch}),null);
    }
  }
});
