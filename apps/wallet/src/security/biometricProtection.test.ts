import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { BiometricProtectionRequired, checkBiometricProtection, prepareProtectedWallet, readProtectionStatus } from "./biometricProtection";
import { WalletOperationLifecycle, RECOVERY_DISPLAY_MS } from "./operationLifecycle";
import { createMobileMnemonic } from "./mnemonicAccount";
import { setupCopy } from "../i18n/setupCopy";

function capabilities(hardware=true,enrolled=true,level=3) { return {hasHardwareAsync:async()=>hardware,isEnrolledAsync:async()=>enrolled,getEnrolledLevelAsync:async()=>level,SecurityLevel:{BIOMETRIC_STRONG:3}}; }
for (const [reason,api] of [["hardware-unavailable",capabilities(false)], ["enrollment-required",capabilities(true,false)], ["strong-enrollment-required",capabilities(true,true,2)]] as const) {
  test(`protection ${reason} fails before recovery material generation`,async()=>{
    let generated=0;
    await assert.rejects(prepareProtectedWallet(()=>checkBiometricProtection(api),async()=>++generated,()=>{}),(error:unknown)=>error instanceof BiometricProtectionRequired&&error.reason===reason);
    assert.equal(generated,0);
  });
}
test("canceled capability checks cannot generate a key",async()=>{
  let current=true,generated=0;const api=capabilities();api.isEnrolledAsync=async()=>{current=false;return true};
  const guard=()=>{if(!current)throw new Error("canceled")};
  await assert.rejects(prepareProtectedWallet(()=>checkBiometricProtection(api,guard),async()=>++generated,guard),/canceled/);
  assert.equal(generated,0);
});
test("late entropy generation is erased when its creation intent was canceled",async()=>{
  let current=true;const bytes=new Uint8Array(32).fill(7);
  await assert.rejects(prepareProtectedWallet(async()=>{},async()=>{current=false;return bytes},()=>{if(!current)throw Error("canceled")},value=>value.fill(0)),/canceled/);
  assert.equal(bytes.some(value=>value!==0),false);
});
test("actual App creation handler keeps only intent through Settings and requires explicit retry",async()=>{
  const source=await readFile(new URL("../../App.tsx",import.meta.url),"utf8");
  const start=source.indexOf("  const beginSetup=async"),end=source.indexOf("  const create=",start);
  assert.ok(start>0&&end>start);
  let enrolled=false,materialCalls=0,pending:any=null,mode="closed",intent:any=null,busy=false;
  const operations=new WalletOperationLifecycle();
  const context={busy:false,setupStarting:{current:false},setupAttempt:{current:0},operations,RECOVERY_DISPLAY_MS,
    setNotice:()=>{},setupInterrupted:"Setup interrupted",setSetupBinding:()=>{},createMobileMnemonic,AppState:{currentState:"active"},manifest:{accounts:[]},BiometricProtectionRequired,prepareProtectedWallet,
    assertStrongBiometrics:async()=>checkBiometricProtection(capabilities(true,enrolled)),
    getRandomBytesAsync:async(count:number)=>{materialCalls++;return new Uint8Array(count).fill(1)},
    setBusy:(value:boolean)=>{busy=value},setError:()=>{},setPendingRecovery:(value:any)=>{pending=value},setSetup:(value:string)=>{mode=value},setProtectionIntent:(value:any)=>{intent=value},localizeError:(_l:any,e:Error)=>e.message,locale:"en",
    rootScope:operations.scope()};
  const binding=source.slice(source.indexOf("function assertSetupBinding(")).split("\n")[0];
  const script=ts.transpile(`${binding}\n${source.slice(start,end)}\nglobalThis.beginSetup=beginSetup;`,{target:ts.ScriptTarget.ES2022});
  runInNewContext(script,context);
  const begin=(context as any).beginSetup;
  const currentIntent=()=>intent;
  await begin("create");assert.equal(materialCalls,0);assert.equal(mode,"create");assert.equal(intent,null);
  await begin("create",12);assert.equal(currentIntent().wordCount,12);assert.equal(materialCalls,0);assert.equal(pending,null);assert.equal(mode,"closed");assert.equal(currentIntent().mode,"create");assert.equal(busy,false);
  // System settings/enrollment changes do not execute the handler automatically.
  enrolled=true;assert.equal(materialCalls,0);assert.equal(mode,"closed");
  await begin(currentIntent().mode,currentIntent().wordCount);assert.equal(materialCalls,1);assert.equal(mode,"create");assert.ok(pending);assert.equal(intent,null);
  pending=null;mode="closed";enrolled=false;
  await begin("import");assert.equal(currentIntent().mode,"import");assert.equal(materialCalls,1);assert.equal(mode,"closed");
  enrolled=true;await begin(currentIntent().mode);assert.equal(mode,"import");assert.equal(materialCalls,1);
});
test("backup and protection actions are localized without translating confirmation token",()=>{
  assert.match(setupCopy("zh-Hans","backupConfirm"),/BACKED UP/);
  assert.match(setupCopy("zh-Hans","save"),/保存/);
  assert.match(setupCopy("en","preserved"),/never creates an account automatically/);
});

test("Android checks strong availability separately from enrollment and never accepts weak or unknown",async()=>{
  const cases=[
    [{strong:11,weak:11},"enrollment-required"],
    [{strong:11,weak:0},"strong-enrollment-required"],
    [{strong:12,weak:0},"strong-enrollment-required"],
    [{strong:12,weak:12},"hardware-unavailable"],
    [{strong:1,weak:0},"temporarily-unavailable"],
    [{strong:15,weak:11},"temporarily-unavailable"],
    [{strong:-1,weak:11},"temporarily-unavailable"],
    [{strong:0},"ready"],
  ] as const;
  for (const [availability,expected] of cases) {
    assert.equal(await readProtectionStatus(()=>checkBiometricProtection(capabilities(),undefined,async()=>availability)),expected);
  }
  assert.equal(await readProtectionStatus(()=>checkBiometricProtection(capabilities(),undefined,async()=>{throw Error("native unavailable")})),"temporarily-unavailable");
  // Even a strong result may not bypass a subsequent failed Expo check.
  assert.equal(await readProtectionStatus(()=>checkBiometricProtection(capabilities(true,true,2),undefined,async()=>({strong:0}))),"strong-enrollment-required");
  let current=true;
  await assert.rejects(checkBiometricProtection(capabilities(),()=>{if(!current)throw Error("expired")},async()=>{
    current=false;return {strong:0};
  }),/expired/);
});

for (const offlineQA of [true,false])test(`actual Settings return rechecks availability without approving or advancing setup (offline=${offlineQA})`,async()=>{
  const source=await readFile(new URL("../../App.tsx",import.meta.url),"utf8");
  const start=source.indexOf("  useEffect(()=>{\n    operations.setAppState(");
  const end=source.indexOf("  useEffect(()=>{if(!pendingRecovery)",start);
  assert.ok(start>0&&end>start);
  const effects:(()=>void|(()=>void))[]=[];
  let active!:(state:string)=>void,restores=0,reloads=0,reads=0;
  const operations=new WalletOperationLifecycle();
  let intent:any={mode:"import",reason:"enrollment-required",error:"old error"};
  const context:any={
    AppState:{currentState:"active",addEventListener:(_name:string,cb:typeof active)=>{active=cb;return {remove(){}}}},
    useEffect:(effect:typeof effects[number])=>effects.push(effect),offlineQA,operations,
    rootScope:operations.scope(),selectedRef:{current:null},cancelAuthorization:()=>{},dispatchLock:()=>{},
    setupOpen:{current:false},setNotice:()=>{},setupInterrupted:"Setup interrupted",
    setupAttempt:{current:0},setupStarting:{current:false},setPendingRecovery:(value:unknown)=>assert.equal(value,null),
    setSetupBinding:(value:unknown)=>assert.equal(value,null),setSetup:(mode:string)=>assert.equal(mode,"closed"),setBusy:()=>{},
    walletConnectRuntime:{restore:async()=>{restores++}},loadHandler:{current:()=>{reloads++}},
    setProtectionIntent:(fn:(intent:any)=>unknown)=>{intent=fn(intent)},protectionIntent:intent,
    readProtectionStatus,assertStrongBiometrics:async()=>{reads++},
    loading:false,manifest:{accounts:[]},storageRestartRequired:false,
  };
  runInNewContext(ts.transpile(source.slice(start,end),{target:ts.ScriptTarget.ES2022}),context);
  const [lifecycle,refresh]=effects;
  assert.ok(lifecycle&&refresh);
  const cleanup=lifecycle();
  const transition=(state:string)=>{context.AppState.currentState=state;active(state)};
  transition("background");transition("active");
  assert.equal(restores,offlineQA?0:1);assert.equal(reloads,1);assert.equal(intent.reason,"checking");assert.equal(intent.error,undefined);
  context.protectionIntent=intent;context.loading=true;refresh();assert.equal(reads,0);
  context.loading=false;refresh();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,1);assert.equal(intent.mode,"import");assert.equal(intent.reason,"ready");
  transition("background");transition("active");context.protectionIntent=intent;
  const cancel=refresh();intent=null;cancel?.();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(intent,null);
  cleanup?.();
});
