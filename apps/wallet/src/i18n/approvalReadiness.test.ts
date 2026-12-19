import test from "node:test";
import assert from "node:assert/strict";
import {canOfferInstallationRequest,explainDeviceCheck,explainInstallation} from "./approvalReadiness";
const facts={api:36,lock:"yes",strong:"enrolled",strongBox:"yes",confirmation:"yes",issuer:"present"};
test("Device inspection cannot infer enrollment from a supporting phone",()=>{
  assert.match(explainDeviceCheck(facts,false),/Device proof still required/);
  assert.match(explainDeviceCheck(facts,true),/仍须核验设备/);
  assert.match(explainDeviceCheck({...facts,issuer:"expired"},false),/Challenge expired/);
  assert.match(explainDeviceCheck({...facts,issuer:"invalid"},true),/配置无法验证/);
});
test("Independent hardware and issuer failures remain visible before creating an account",()=>{
  const x=explainDeviceCheck({...facts,strong:"setup",confirmation:"no",issuer:"missing"},true);
  assert.match(x,/录入/);assert.match(x,/无法批准交易/);assert.match(x,/缺少签发配置/);
  for(const v of [undefined,null,{api:36,issuer:"unexpected",strong:"unexpected"}]) {
    const s=explainDeviceCheck(v,false);
    assert.match(s,/Unavailable/);assert.doesNotMatch(s,/unexpected|Set up|Issuer key included/);
  }
});
test("An issuer floor never claims support or approval for this specific transaction",()=>{
  const tee=explainDeviceCheck({...facts,minimum:2,strongBox:"no"},true);
  assert.match(tee,/二级，可用 TEE/);
  assert.match(tee,/可要求三级/);
  assert.match(tee,/StrongBox · 当前不可用/);
  assert.match(explainDeviceCheck({...facts,issuer:"legacy",minimum:3},false),/Level 3 requires Android 12/);
  assert.match(explainDeviceCheck({...facts,api:29,minimum:2},false),/credentials require Android 11/);
  for(const issuer of ["invalid","missing","expired","unsupported"]) {
    const text=explainDeviceCheck({...facts,issuer,minimum:3},true);
    assert.match(text,/登记等级未确定/);
    assert.doesNotMatch(text,/登记最低要求/);
  }
});
test("missing issuer requires an update without clearing prior requests or authorizations",()=>{
  const noIssuer={...facts,minimum:2,issuer:"missing",confirmation:"no"};
  const zh=explainDeviceCheck(noIssuer,true);
  assert.match(zh,/原签名.*更新/);
  assert.match(zh,/不要卸载或清除数据/);
  assert.match(zh,/需要支持受保护确认的设备/);
  assert.doesNotMatch(zh,/准备设备审批证明/);
  assert.match(explainDeviceCheck(noIssuer,false),/Do not uninstall or clear/);
});
test("guide qualified users to inspect an enrollment, never promise a new one",()=>{
  const device={...facts,minimum:2,strongBox:"no"};
  assert.match(explainDeviceCheck(device,true),/准备设备审批证明.*原申请/);
  for(const value of [{minimum:3},{api:29},{confirmation:"unknown"},{strong:"setup"},{lock:"no"},{issuer:"expired"},{minimum:undefined}]){
    assert.doesNotMatch(explainDeviceCheck({...device,...value},true),/准备设备审批证明/);
  }
});
test("pre-enrollment comparison includes only the actual APK fields and configured issuer",()=>{
  const installed={build:"49",appSigner:"ab".repeat(32),issuerFingerprint:"cd".repeat(32),issuer:"present",other:"hidden"};
  const chinese=explainInstallation(installed,true)!;
  assert.match(chinese,/com\.ynxweb4\.wallet · Build 49/);
  assert.ok(chinese.includes(installed.appSigner)&&chinese.includes(installed.issuerFingerprint));
  assert.doesNotMatch(chinese,/hidden/);
  for(const issuer of ["missing","expired","invalid","unsupported","legacy",undefined]){
    const view=explainInstallation({...installed,issuer},false)!;
    assert.ok(!view.includes(installed.issuerFingerprint));
    assert.match(view,/does not prove enrollment/);
  }
  for(const row of [{build:"049"},{build:"49\nfoo"},{appSigner:"0".repeat(64)},{appSigner:"wrong"}])
    assert.equal(explainInstallation({...installed,...row},false),null);
});
test("First launch only offers request export on a compatible installation with the issuer key",()=>{
  const ready={...facts,minimum:2,build:"54",appSigner:"12".repeat(32),issuerFingerprint:"34".repeat(32)};
  assert.equal(canOfferInstallationRequest({...ready,strongBox:"no",api:30}),true);
  assert.equal(canOfferInstallationRequest({...ready,minimum:3}),true);
  for(const diff of [{issuer:"missing"},{issuer:"legacy"},{issuer:"invalid"},{issuerFingerprint:""},
    {issuerFingerprint:"00".repeat(32)},{build:""},{appSigner:"?"},{api:29},{minimum:4},
    {minimum:3,strongBox:"no"},{minimum:3,api:30},{lock:"no"},{strong:"setup"},{confirmation:"unknown"}])
    assert.equal(canOfferInstallationRequest({...ready,...diff}),false);
  assert.equal(canOfferInstallationRequest(null),false);
});

test("only report the exact installed APK digest, never use it as issuer authority",()=>{
  const installed={build:"57", appSigner:"ab".repeat(32), issuer:"missing", apkSha256:"21".repeat(32)};
  assert.ok(explainInstallation(installed,true)?.includes("已安装 APK SHA-256\n"+installed.apkSha256));
  assert.ok(explainInstallation(installed,false)?.includes("Installed APK SHA-256\n"+installed.apkSha256));
  assert.ok(!canOfferInstallationRequest(installed));
  for (const apkSha256 of [null, "00".repeat(32), "A5".repeat(32), installed.apkSha256+"\n", "invalid"]) {
    assert.match(explainInstallation({...installed,apkSha256},false)!,/Full APK digest unavailable/);
  }
});

test("missing issuer or biometrics still distinguishes observed local files without granting a new request",()=>{
  for(const issuer of ["missing","invalid","present"]) for(const strong of ["setup","unknown"]){
    const row={...facts,minimum:2,issuer,strong,enrollmentRecords:"present"};
    assert.match(explainDeviceCheck(row,true),/发现登记相关文件.*尚未核实/);
    assert.match(explainDeviceCheck(row,true),/不要重新申请或重置/);
    assert.match(explainDeviceCheck(row,false),/contents and current status are unverified/);
    assert.equal(canOfferInstallationRequest(row),false);
  }
});
test("an unlocked release can explain the retained-request inquiry even without current hardware",()=>{
  const retained={...facts,issuerFingerprint:"ab".repeat(32),appSigner:"cd".repeat(32),build:"80",
    minimum:3,confirmation:"no",enrollmentRecords:"present"};
  assert.match(explainDeviceCheck(retained,true,"account"),/核对原申请.*比对先前保存的申请文件/);
  assert.match(explainDeviceCheck(retained,false,"account"),/Check original request.*compare the saved request/);
  assert.equal(canOfferInstallationRequest(retained),false);
  for(const context of ["locked","lab","firstLaunch"] as const)
    assert.doesNotMatch(explainDeviceCheck(retained,false,context),/Check original request/);
  for(const diff of [{issuer:"legacy"},{issuer:"missing"},{issuer:"invalid"},{enrollmentRecords:"unknown"},
    {enrollmentRecords:"not-observed"},{api:27}])
    assert.doesNotMatch(explainDeviceCheck({...retained,...diff},false,"account"),/Check original request/);
  assert.doesNotMatch(explainDeviceCheck(retained,false,"account",false),/Prepare device approval proof/);
});
test("absence and failed local observations cannot imply no enrollment or an empty original journal",()=>{
  assert.match(explainDeviceCheck({...facts,enrollmentRecords:"not-observed"},false),/does not prove no prior enrollment or operation/);
  for(const enrollmentRecords of [undefined,"unknown","present\nUNTRUSTED",{},0]){
    const text=explainDeviceCheck({...facts,enrollmentRecords},false);
    assert.match(text,/could not be checked/);
    assert.doesNotMatch(text,/UNTRUSTED|No enrollment files were observed/);
  }
});
test("device check explains independent issuer prerequisites without offering a software or test replacement",()=>{
  for(const issuer of ["missing","present"]){
    assert.match(explainDeviceCheck({...facts,issuer},true),/不能完成自助登记/);
    assert.match(explainDeviceCheck({...facts,issuer},false),/Software keys or test credentials cannot replace/);
  }
});

test("phone screening separates levels 2/3 and unknown from a known missing requirement",()=>{
  const states=["yes","no","unknown"];
  for(const api of [29,30,31,36]) for(const lock of states) for(const confirmation of states)
    for(const strong of ["enrolled","setup","missing","unknown"]) for(const strongBox of states){
      const phone={api,lock,confirmation,strong,strongBox,issuer:"missing"};
      const screen=explainDeviceCheck(phone,true,"lab");
      for(const level of [2,3]){
        const ready=api>=30&&lock==="yes"&&confirmation==="yes"&&strong==="enrolled"&&
          (level===2||api>=31&&strongBox==="yes");
        const possible=api>=30&&lock!=="no"&&confirmation!=="no"&&(strong==="enrolled"||strong==="unknown")&&
          (level===2||api>=31&&strongBox!=="no");
        const expected=ready?"初筛满足":possible?"需复查":"条件未满足";
        assert.ok(screen.includes((level===2?"二级":"三级")+" · "+expected),JSON.stringify(phone));
      }
      assert.match(screen,/无法登记/);
      assert.doesNotMatch(screen,/准备设备审批证明|打开“设备请求”/);
      assert.equal(canOfferInstallationRequest(phone),false);
    }
});

test("locked checks reveal only public device conditions and never consult the enrollment state",()=>{
  const phone={...facts,minimum:2,build:"78",issuerFingerprint:"ab".repeat(32)};
  for(const key of ["issuer","issuerFingerprint","enrollmentRecords","minimum","build","appSigner","apkSha256"]){
    Object.defineProperty(phone,key,{get(){throw Error("not for the lock screen")}});
  }
  for(const zh of [false,true]){
    const locked=explainDeviceCheck(phone,zh,"locked");
    assert.match(locked,zh?/三级 · 初筛满足/:/Level 3 · Preliminary checks met/);
    assert.doesNotMatch(locked,/原申请|准备设备审批证明|设备请求|Build 78|issuer|file|Device request|ab{2}/i);
    assert.match(locked,zh?/不证明/:/does not verify/i);
  }
});

test("first launch only explains the public request on a configured release, never a lab or a locked account",()=>{
  const ready={...facts,minimum:2,build:"78",appSigner:"12".repeat(32),issuerFingerprint:"34".repeat(32)};
  assert.match(explainDeviceCheck(ready,true,"firstLaunch"),/设备请求.*公开/);
  assert.doesNotMatch(explainDeviceCheck(ready,true,"firstLaunch"),/进入账户页/);
  for(const diff of [{issuer:"missing"},{issuer:"legacy"},{confirmation:"unknown"},{appSigner:""}]){
    assert.doesNotMatch(explainDeviceCheck({...ready,...diff},true,"firstLaunch"),/设备请求|进入账户页/);
  }
  assert.doesNotMatch(explainDeviceCheck(ready,true,"lab"),/设备请求|准备设备审批证明/);
  assert.match(explainDeviceCheck(ready,true,"account"),/进入账户页/);
});
