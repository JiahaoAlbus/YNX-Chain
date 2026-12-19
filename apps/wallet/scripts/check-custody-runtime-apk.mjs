// Post-package control for an Android Wallet with split Auth / Core V2.
// Offline and read only. Does not certify an issuer, registration or payment.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash, createPublicKey, ECDH} from "node:crypto";
import {readFileSync, createReadStream, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const abi = "arm64-v8a";
const runtime = "libynx_artifact_release.so";
const custody = "libynx_pq_custody.so";
const digest = "d9c1910bd22dde95bae01dc6e876f8831350027fc0027a050c0c0ed49ac08034";
const required = [
  "YNXAuthSourceStatementVerifyV2",
  "YNXTransactionBatchSignOnceV2",
  "YNXTransactionBatchReadOriginalV2",
];
const sha = async path => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
};
const text = (exe,...args) => execFileSync(exe,args,{encoding:"utf8",maxBuffer:16*1024*1024});

const v2 = "ynx-approval-issuer-p256.v2";
const v1 = "ynx-approval-challenge.v1";

// Compare the one intended release input with the actual archive. This
// guards the handoff only. Authorization stays with the reviewed issuer.
export function verifyApprovalAssets(variant, entries, source, packaged) {
  const names = entries.filter(name => /(^|\/)(ynx-approval-|approval-reviewer\.)/.test(name));
  const inputs = variant === "release" ? [v1,v2].filter(name=>source.has(name)) : [];
  assert(inputs.length<=1, "Conflicting approval assets");
  assert.deepEqual(names,inputs.map(name=>"assets/"+name),"Unexpected or missing approval asset");
  if(!inputs.length) return {mode:"unconfigured"};
  const name = inputs[0];
  const bytes = source.get(name);
  assert(bytes.length>0 && bytes.length<=256 && bytes.equals(packaged("assets/"+name)),
    "Approval asset input mismatch");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if(name===v1) return {mode:"legacy",sha256};
  const record=/^YNX2-ISSUER ([23]) (3059301306072a8648ce3d020106082a8648ce3d03010703420004[0-9a-f]{128})\n$/.exec(bytes.toString("latin1"));
  assert(record && record[0].length===bytes.length,"Invalid issuer record");
  const der = Buffer.from(record[2],"hex");
  const key = createPublicKey({key:der,format:"der",type:"spki"});
  assert.equal(key.asymmetricKeyDetails?.namedCurve,"prime256v1");
  assert(der.equals(key.export({format:"der",type:"spki"})));
  const point = der.subarray(-65);
  assert(point.equals(ECDH.convertKey(point,"prime256v1")));
  return {mode:"v2",sha256,minimum:Number(record[1]),spkiSha256:createHash("sha256").update(der).digest("hex")};
}

function approvalAssets(variant,entries,apk) {
  const source = new Map();
  if(variant==="release") for(const name of [v1,v2]){
    const path = fileURLToPath(new URL("../android/app/src/release/assets/"+name,import.meta.url));
    const stat = lstatSync(path,{throwIfNoEntry:false});
    if(!stat) continue;
    assert(stat.isFile() && stat.size>0 && stat.size<=256 && realpathSync(path)===path);
    source.set(name,readFileSync(path));
  }
  return verifyApprovalAssets(variant,entries,source,name=>execFileSync("unzip",["-p",apk,name],{maxBuffer:256}));
}

function elf(readelf,path) {
  const headers = text(readelf,"-h","-l","-d","--wide",path);
  assert.match(headers,/Class:\s+ELF64/);
  assert.match(headers,/Machine:\s+AArch64/);
  assert.match(headers,/Type:\s+DYN\b/);
  const names = tag => headers.split("\n").filter(line => line.includes("("+tag+")"))
    .map(line => line.match(/\[([^\]]+)\]/)?.[1]);
  return {soname:names("SONAME"),needed:names("NEEDED")};
}

export function verifyImports(readelf,consumer) {
  const {needed} = elf(readelf,consumer);
  assert.equal(needed.filter(name => name===runtime).length,1,"Missing single Core V2 dependency");
  const symbols = text(readelf,"--dyn-syms","--wide",consumer).split("\n");
  for(const symbol of required){
    const imports = symbols.filter(line=>line.trim().endsWith(" "+symbol));
    assert.equal(imports.length,1,"Expected one import of "+symbol);
    assert.match(imports[0],/\bFUNC\s+GLOBAL\s+DEFAULT\s+UND\s+/);
  }
  assert(!symbols.some(line=>/\bYNXTransactionBatchSignV1\s*$/.test(line)),"Legacy signer");
  return needed;
}

function packages(path) {
  const stat = lstatSync(path);
  if(stat.isFile() && path.endsWith(".apk")) return [path];
  assert(stat.isDirectory(),"Expected an APK or the APK output directory");
  const found = readdirSync(path,{recursive:true}).filter(name=>name.endsWith(".apk")).sort();
  assert(found.length,"No APK outputs");
  return found.map(name=>join(path,name));
}

async function check(apk,readelf,aapt,variant,work,lab,...inputs) {
  assert(lstatSync(apk).isFile());
  const apkSha256 = await sha(apk);
  const entries = text("unzip","-Z","-1",apk).trimEnd().split("\n");
  const native = entries.filter(name => name.endsWith(".so"));
  assert.equal(new Set(native).size,native.length,"Duplicate library entry");
  assert(native.every(name => /^lib\/arm64-v8a\/[A-Za-z0-9_+.@-]+\.so$/.test(name)),
    "Unexpected ABI or library outside the native directory");
  const libraries = native.map(name=>basename(name));
  assert(libraries.includes(runtime),"Missing original Core V2 runtime");
  function extract(name){
    execFileSync("unzip",["-qq","-n",apk,"lib/"+abi+"/"+name,"-d",work]);
    const actual = join(work,"lib",abi,name);
    assert(lstatSync(actual).isFile(),"Expected a regular native library");
    return actual;
  }
  const core = extract(runtime);
  assert.equal(await sha(core),digest,"Packaged Core V2 bytes changed");
  assert.deepEqual(elf(readelf,core).soname,[runtime]);
  const info = text(aapt,"dump","badging",apk);
  const pkg = info.match(/^package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'/m);
  assert(pkg,"Missing Android package identity");
  assert.equal(pkg[1],"com.ynxweb4.wallet","Only Wallet debug/release may use custody. Observer and offline APKs cannot transact");
  assert.equal(/^application-debuggable$/m.test(info),variant==="debug","Build type mismatch");
  assert.match(info,/^native-code: 'arm64-v8a'$/m);
  let labInputs;
  if(variant==="custodyLab"||variant==="deviceLab"){
    const phone=variant==="deviceLab";
    const deployment=phone?inputs.shift():undefined;
    const {verifyLabAssets,verifyLabEntry,verifyPhoneEntry,labAssets:expected}=await import("./direct-ledger-1219/verify.mjs");
    (phone?verifyPhoneEntry:verifyLabEntry)(entries,info,text(aapt,"dump","xmltree",apk,"AndroidManifest.xml"),
      ()=>execFileSync("unzip",["-p",apk,"assets/index.android.bundle"],{maxBuffer:32*1024*1024}));
    const asset=name=>execFileSync("unzip",["-p",apk,name],{maxBuffer:4096});
    if(phone){
      const {verifyDeviceAssets,verifyDeviceDex}=await import("./direct-device-1219/prepare.mjs");
      labInputs=verifyDeviceAssets(inputs,entries,asset);
      assert.equal(new Set(entries).size,entries.length,"Device package contains overlapping files");
      const deployed=verifyDeviceDex(inputs,entries,
        name=>execFileSync("unzip",["-p",apk,name],{maxBuffer:64*1024*1024}));
      assert.deepEqual(deployed,labInputs,"Device TLS evidence changed");
    }else{
      labInputs=verifyLabAssets(inputs,entries,asset);
    }
    for(const path of [...expected,"lib/arm64-v8a/libynx_lab_runtime.so"]){
      const bytes=execFileSync("unzip",["-p",apk,path],{maxBuffer:262144});
      const base=phone&&path.startsWith("assets/isolated-leaf.")?deployment:lab;
      assert(bytes.equals(readFileSync(join(base,path.replace(/^lib\//,"libs/")))),"Original HTTPS input mismatch: "+path);
    }
    assert.deepEqual(libraries.filter(name=>name.startsWith("libynx")).sort(),[runtime,"libynx_lab_runtime.so",custody]);
  }else{
    assert(!pkg[3].endsWith("-custody-lab")&&!pkg[3].endsWith("-device-lab"));
    assert(!entries.some(name=>name.startsWith("assets/isolated-")),"Observer assets");
    assert.deepEqual(libraries.filter(name=>name.startsWith("libynx")).sort(),[runtime,custody]);
  }
  const enrollmentAsset = approvalAssets(variant,entries,apk);
  const consumer = extract(custody);
  const needed = verifyImports(readelf,consumer);
  assert.deepEqual(elf(readelf,consumer).soname,[custody]);
  for(const name of needed){
    if(!/^(?:lib(?:c|m|log|dl|android|z)\.so)$/.test(name)){
      assert(libraries.includes(name),"Missing custody dependency "+name);
    }
  }
  // An extra runtime with a different filename can still shadow a SONAME.
  for(const name of libraries){
    if(name===runtime||name===custody)continue;
    const {soname} = elf(readelf,extract(name));
    assert(!soname.includes(runtime)&&!soname.includes(custody),"Duplicate Core or custody SONAME");
  }
  assert.equal(await sha(apk),apkSha256,"APK changed during verification");
  return {apk:basename(apk),apkSha256,variant,versionCode:pkg[2],versionName:pkg[3],abi,
    runtimeSha256:digest,custodySha256:await sha(consumer),needed,enrollmentAsset,
    labInputs,installed:false,deviceApprovalVerified:false};
}

async function main([input,original,ndk,tools,variant,...rest]) {
  assert(input && original && ndk && tools && (["debug","release"].includes(variant) && !rest.length || ((variant==="custodyLab" && rest.length===5) || (variant==="deviceLab" && rest.length===8)) && rest.every(Boolean)),
    "Expected APK or output directory, Core shared library, NDK, build-tools, debug|release|custodyLab|deviceLab [staging [phoneDeployment] config configSHA256 leafDER leafSHA256 [host prefix]]");
  assert(lstatSync(original).isFile()&&basename(original)===runtime);
  assert.equal(await sha(original),digest,"Core input does not match the pinned Android runtime");
  const prebuilt = process.platform==="darwin"?"darwin-x86_64":"linux-x86_64";
  const readelf = join(ndk,"toolchains","llvm","prebuilt",prebuilt,"bin","llvm-readelf");
  const snapshots = [];
  for(const apk of packages(resolve(input))){
    const work = mkdtempSync(join(tmpdir(),"ynx-apk-runtime-"));
    try { snapshots.push(await check(apk,readelf,join(tools,"aapt"),variant,work,...rest)); }
    finally { rmSync(work,{recursive:true,force:true}); }
  }
  assert.equal(await sha(original),digest,"Core input changed during verification");
  console.log(JSON.stringify(snapshots));
}

if(process.argv[1] && process.argv[1]!=="-" && fileURLToPath(import.meta.url)===realpathSync(process.argv[1])){
  await main(process.argv.slice(2));
}
