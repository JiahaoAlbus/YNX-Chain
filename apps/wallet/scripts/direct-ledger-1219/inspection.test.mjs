import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import ts from "typescript";

const read = path => readFileSync(new URL("../../"+path,import.meta.url),"utf8");
const app = read("App.tsx");

test("both inspection builds include the original location verifier, without enrollment UI", () => {
  const gradle=read("android/app/build.gradle");
  const stage=block(gradle,"def stageCustodyLabReader =", "def prepareDeviceLedger =");
  for(const kind of ["custodyLab","deviceLab"]) {
    assert(gradle.includes(kind+'.java.srcDir layout.buildDirectory.dir(\'generated/custodyLabReader\')'));
  }
  const inputs=Array.from(stage.matchAll(/"\*\*\/([A-Za-z]+\.kt)"/g), match=>match[1]);
  assert.deepEqual(inputs.sort(),[
    "ApprovalReadiness.kt","DeviceChallenge.kt","EnrollmentLocation.kt","EnrollmentRequest.kt",
    "EnrollmentStore.kt","IssuerChallenge.kt","LedgerObserver.kt"
  ]);
  const location=read("android/app/src/withCustody/java/com/ynxweb4/wallet/EnrollmentLocation.kt");
  assert.match(location,/fun binding\(originalHash: String\)/);
  assert.doesNotMatch(location,/android\.app\.|startActivity|\.openRequest\(|\.exportRequest\(/);
});
const block = (source,start,end) => {
  const left = source.indexOf(start);
  const right = source.indexOf(end,left+start.length);
  assert(left >= 0 && right > left);
  return source.slice(left,right);
};
const flags = block(app,"const observerQA=","function WalletApp(");
const check = block(app,"function DeviceApprovalCheck(","function EmptyWallet(");
const compiled = ts.transpileModule(flags+check+
  "\nreturn {DeviceApprovalCheck,custodyLab,offlineQA,registeredNetwork};",{
  fileName:"App.tsx",compilerOptions:{target:ts.ScriptTarget.ES2022,
    module:ts.ModuleKind.None,jsx:ts.JsxEmit.React}
}).outputText;

function render(version,modules){
  const alerts=[];
  let change;
  const scope={
    walletApplicationId:"com.ynxweb4.wallet", nativeApplicationVersion:version,
    Platform:{OS:"android"},NativeModules:modules,Alert:{alert:(...args)=>alerts.push(args)},
    AppState:{currentState:"active",addEventListener:(_,callback)=>{change=callback;return {remove(){}}}},
    useEffect:effect=>effect(),useState:value=>[value,()=>{}],useRef:current=>({current}),useMemo:fn=>fn(),
    styles:{},SecondaryButton:"button",React:{createElement:(_type,props)=>props},
    selectedTransferNetwork:()=>assert.fail("Lab requested transfer setup"),
    canOfferInstallationRequest:()=>assert.fail("Lab attempted request admission"),
    explainInstallation:row=>row?.metadata,explainDeviceCheck:()=>"Device conditions only"
  };
  const entry = new Function(...Object.keys(scope),compiled)(...Object.values(scope));
  const button = entry.DeviceApprovalCheck({firstLaunch:true,locale:"en"});
  return {...entry,button,alerts,background:()=>change("background")};
}
const lab="1.0.80-testnet-preview-custody-lab";
const settle = ()=>new Promise(resolve=>setImmediate(resolve));

test("lab never selects the release enrollment module, including stale or unavailable metadata",async()=>{
  const forbidden=()=>assert.fail("Must not open device enrollment");
  const release={available:true,inspectDevice:forbidden,openRequest:forbidden};
  for(const version of [lab,"1.0.70-testnet-preview-custody-lab","1.0.68-testnet-preview-custody-lab","1.0.37-testnet-preview-custody-lab"]){
    const missing=render(version,{YNXApprovalSetup:release});
    assert(missing.custodyLab && missing.offlineQA);
    assert.equal(missing.registeredNetwork(),null);
    assert.equal(missing.button,null);
    let reads=0;
    const page=render(version,{YNXApprovalSetup:release,YNXApprovalInspection:{
      available:true,openRequest:forbidden,inspectDevice:async()=>{reads++;return {metadata:"Public metadata"}}
    }});
    page.button.onPress();await settle();
    assert.equal(reads,1);
    assert.deepEqual(page.alerts[0][2].map(button=>button.text),["Check installation","Close"]);
    page.alerts[0][2][0].onPress();
    assert.equal(page.alerts[1][1],"Public metadata");
  }
  assert.equal(render(null,{}).registeredNetwork(),null);
});

test("backgrounding the lab invalidates the outstanding inspection",async()=>{
  let release;
  const page=render(lab,{YNXApprovalInspection:{inspectDevice:()=>new Promise(resolve=>{release=resolve})}});
  page.button.onPress();
  page.background();release({metadata:"Old response"});await settle();
  assert.deepEqual(page.alerts,[]);
});

test("release keeps its own inspection, with no fallback to a lab method",async()=>{
  let inspected=0;
  const page=render("1.0.54-testnet-preview-custody",{
    YNXApprovalInspection:{inspectDevice:()=>assert.fail("Release borrowed lab inspection")},
    YNXApprovalSetup:{available:false,inspectDevice:async()=>{inspected++;return {metadata:"No issuer"}}}
  });
  assert(!page.custodyLab && page.offlineQA);
  page.button.onPress();await settle();
  assert.equal(inspected,1);
  assert.deepEqual(page.alerts[0][2].map(button=>button.text),["Check installation","Close"]);
});

test("only release can open the enrollment store, while the lab module exposes just inspection",()=>{
  const common="android/app/src/withCustody/java/com/ynxweb4/wallet/";
  const store=read(common+"EnrollmentStore.kt");
  assert.match(store,/class EnrollmentStore private constructor/);
  assert.match(store,/fun open\(ctx: Context\): EnrollmentStore \{\s*requirePackage\(ctx\)/);
  assert.match(store,/fun requirePackage\(ctx: Context\) \{\s*check\(BuildConfig.BUILD_TYPE == "release"\)\s*requireInspectionPackage\(ctx\)/);
  const checks=block(store,"fun requireInspectionPackage","fun open(ctx:");
  assert.match(checks,/ctx.packageName == "com\.ynxweb4\.wallet"/);
  assert.match(checks,/FLAG_DEBUGGABLE == 0/);
  assert.match(checks,/apkContentsSigners\.single\(\)/);
  assert.match(checks,/Os\.O_RDONLY|OsConstants\.O_RDONLY/);
  assert.doesNotMatch(checks,/keyStore\(|reserve\(|Os\.write|\.delete\(/);
  const adapter=read("android/app/src/custodyLab/java/com/ynxweb4/wallet/CustodyPackages.kt");
  assert.deepEqual(adapter.match(/@ReactMethod[^\n]*/g),[
    "@ReactMethod fun inspectDevice(promise: Promise) = inspection.inspectDevice(promise)"
  ]);
  assert.doesNotMatch(adapter,/YNXApprovalSetup|\.open\(|\.openRequest\(|startActivity/);
  const inspection=read(common+"ApprovalReadiness.kt");
  assert.doesNotMatch(inspection,/EnrollmentStore\.open|keyStore\(|\.exportRequest\(|startActivity/);
  assert.match(inspection,/check\(active\(\)\)[^]*approvalReadiness\(host\)[^]*check\(active\(\)\)[^]*promise\.resolve/);
});
