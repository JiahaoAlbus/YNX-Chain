import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {labInputs,verifyLabEntry,verifyPhoneEntry} from "./verify.mjs";

// Packaging metadata controls only. No enrollment, issuer or TLS credentials.
const name = "1.0.80-testnet-preview-custody-lab";
const files = ["assets/index.android.bundle"];
const info = "package: name='com.ynxweb4.wallet' versionCode='86' versionName='" + name +
  "'\nuses-permission: name='android.permission.INTERNET'";
const manifest = [
  "E: queries (line=3)", 'A: android:name="android.intent.action.VIEW"',
  "E: application (line=18)", "A: android:allowBackup(0x01010280)=(type 0x12)0x0",
  "A: android:usesCleartextTraffic(0x010104ec)=(type 0x12)0x0",
  'A: android:name="com.ynxweb4.wallet.CustodyLabLauncher"'
].join("\n");
const markers = [name, "YNXApprovalInspection", "YNXIsolatedLedger", "tlsLab"];
const check = (entries=files, badging=info, tree=manifest, js=markers) =>
  verifyLabEntry(entries,badging,tree,()=>Buffer.from(js.join("\0")));

test("require same application, installed version and embedded lab JS",()=>{
  check();
  for (const key of markers) assert.throws(()=>check(files,info,manifest,markers.filter(v=>v!==key)));
  for (const invalid of [info.replace("86","65"),info.replace("86","43"),info.replace(".wallet'",".wallet.observer'"),
    info+"\napplication-debuggable",info.replace("INTERNET","VIBRATE")]) assert.throws(()=>check(files,invalid));
  for (const invalid of [[],[...files,...files],[...files,"assets/lab.key"]]) assert.throws(()=>check(invalid));
});

test("only the phone-specific read-only version and network contract match deviceLab",()=>{
  const own = "1.0.81-testnet-preview-device-lab";
  const data = info.replace(name,own).replace("versionCode='86'","versionCode='87'")+
    "\nuses-permission: name='android.permission.ACCESS_NETWORK_STATE'";
  const required = [own,"YNXApprovalInspection","YNXIsolatedLedger","tlsPhoneLab","deviceLab"];
  const phone = (meta=data,words=required,body=manifest,entries=files) =>
    verifyPhoneEntry(entries,meta,body,()=>Buffer.from(words.join("|")));
  phone();
  for(const word of required) assert.throws(()=>phone(data,required.filter(w=>w!==word)));
  for(const stale of [info,data.replace("87","86"),data.replace(own,name),
    data.replace("ACCESS_NETWORK_STATE","ACCESS_WIFI_STATE"), data+"\napplication-debuggable"])
    assert.throws(()=>phone(stale));
  assert.throws(()=>phone(data,markers));
  assert.throws(()=>verifyLabEntry(files,data,manifest,()=>Buffer.from(required.join("|"))));
  for(const bad of ["android.intent.action.VIEW","android.intent.category.BROWSABLE",
    "android:scheme","ApprovalEnrollmentActivity"])assert.throws(()=>phone(data,required,manifest+"\n"+bad));
  assert.throws(()=>phone(data,required,manifest,[...files,"assets/server.pem"]));
});

test("distinguish outbound queries from exposed handlers and refuse backup or HTTP",()=>{
  check();
  for (const suffix of ["android.intent.action.VIEW","android.intent.category.BROWSABLE",
    "android:scheme","ApprovalEnrollmentActivity"]) assert.throws(()=>check(files,info,manifest+"\n"+suffix));
  for (const field of ["usesCleartextTraffic","allowBackup"]) {
    const changed = manifest.split("\n").map(line=>line.includes(field)?line.replace(/0x0$/,"0xffffffff"):line);
    assert.throws(()=>check(files,info,changed.join("\n")));
  }
});

test("the HTTPS launcher and package accept the same port range and require external digests",()=>{
  const scratch = mkdtempSync(join(tmpdir(),"wallet-public-input-"));
  try {
    const config = join(scratch,"config.json");
    const sha = b=>createHash("sha256").update(b).digest("hex");
    for (const port of [38011,38012,47991,47992]) {
      const bytes=Buffer.from(JSON.stringify({port,nativeGenesisHash:"a".repeat(64),
        cometGenesisSHA256:"b".repeat(64),migrationStateHash:"c".repeat(64)})+"\n");
      writeFileSync(config,bytes);
      assert.throws(()=>labInputs([config,"0".repeat(64),config,sha(bytes)]),/Deployment digest mismatch/);
      // The in-range cases must reach certificate verification and reject
      // this non-certificate. No live leaf is needed for the boundary test.
      assert.throws(()=>labInputs([config,sha(bytes),config,"0".repeat(64)]),
        port===38011||port===47992?/Port outside/:/Unexpected lab certificate/);
    }
  } finally { rmSync(scratch,{recursive:true}); }
});

test("version86 emulator and version87 phone cannot reuse a number, earlier bundle or earlier APK pair",()=>{
  for(const stale of [info.replace("versionCode='86'","versionCode='87'"),info.replace("versionCode='86'","versionCode='62'"),
    info.replace(name,"1.0.56-testnet-preview-custody-lab")])assert.throws(()=>check(files,stale));
  const own="1.0.81-testnet-preview-device-lab",words=[own,"YNXApprovalInspection","YNXIsolatedLedger","tlsPhoneLab","deviceLab"];
  const data=info.replace(name,own).replace("versionCode='86'","versionCode='87'")+"\nuses-permission: name='android.permission.ACCESS_NETWORK_STATE'";
  for(const stale of [data.replace("versionCode='87'","versionCode='86'"),data.replace("versionCode='87'","versionCode='63'"),data.replace(own,"1.0.57-testnet-preview-device-lab")])
    assert.throws(()=>verifyPhoneEntry(files,stale,manifest,()=>Buffer.from(words.join("|"))));
});

test("86/87 reject previous APK metadata, mixed versions and stale bundle markers",()=>{
  const phone="1.0.81-testnet-preview-device-lab";
  const words=[phone,"YNXApprovalInspection","YNXIsolatedLedger","tlsPhoneLab","deviceLab"];
  const current=info.replace(name,phone).replace("versionCode='86'","versionCode='87'")+"\nuses-permission: name='android.permission.ACCESS_NETWORK_STATE'";
  for(const [verify,badging,js,code,version,oldCode,oldVersion] of [
    [verifyLabEntry,info,markers,"86",name,"64","1.0.58-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"65","1.0.59-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"66","1.0.60-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"67","1.0.61-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"68","1.0.62-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"69","1.0.63-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"70","1.0.64-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"71","1.0.65-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"72","1.0.66-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"73","1.0.67-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"74","1.0.68-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"75","1.0.69-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"76","1.0.70-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"77","1.0.71-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"78","1.0.72-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"79","1.0.73-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"80","1.0.74-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"81","1.0.75-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"82","1.0.76-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"83","1.0.77-testnet-preview-device-lab"],
    [verifyLabEntry,info,markers,"86",name,"84","1.0.78-testnet-preview-custody-lab"],
    [verifyPhoneEntry,current,words,"87",phone,"85","1.0.79-testnet-preview-device-lab"]
  ]){
    const staleCode=badging.replace("versionCode='"+code+"'","versionCode='"+oldCode+"'");
    for(const stale of [staleCode,staleCode.replace(version,oldVersion),badging.replace(version,oldVersion)]){
      assert.throws(()=>verify(files,stale,manifest,()=>Buffer.from(js.join("|"))));
    }
    assert.throws(()=>verify(files,badging,manifest,()=>Buffer.from(js.map(word=>word===version?oldVersion:word).join("|"))));
  }
});
