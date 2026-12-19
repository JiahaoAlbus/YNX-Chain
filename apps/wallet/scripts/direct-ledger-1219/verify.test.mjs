import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {labInputs,verifyLabEntry} from "./verify.mjs";

// Packaging metadata controls only. No enrollment, issuer or TLS credentials.
const name = "1.0.56-testnet-preview-custody-lab";
const files = ["assets/index.android.bundle"];
const info = "package: name='com.ynxweb4.wallet' versionCode='62' versionName='" + name +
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
  for (const invalid of [info.replace("62","61"),info.replace("62","43"),info.replace(".wallet'",".wallet.observer'"),
    info+"\napplication-debuggable",info.replace("INTERNET","VIBRATE")]) assert.throws(()=>check(files,invalid));
  for (const invalid of [[],[...files,...files],[...files,"assets/lab.key"]]) assert.throws(()=>check(invalid));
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
