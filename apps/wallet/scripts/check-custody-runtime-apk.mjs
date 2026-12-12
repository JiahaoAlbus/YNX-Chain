// Post-package control for an Android Wallet with split Auth / Core V2.
// Offline and read only. Does not certify an issuer, registration or payment.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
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

async function check(apk,readelf,aapt,variant,work,lab) {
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
  if(variant==="custodyLab"){
    assert.equal(pkg[2],"43");
    assert.equal(pkg[3],"1.0.37-testnet-preview-custody-lab");
    const expected=["assets/isolated-leaf.der","assets/isolated-leaf.sha256","assets/isolated-ledger.txt"];
    assert.deepEqual(entries.filter(name=>name.startsWith("assets/isolated-")).sort(),expected);
    for(const path of [...expected,"lib/arm64-v8a/libynx_lab_runtime.so"]){
      const bytes=execFileSync("unzip",["-p",apk,path],{maxBuffer:262144});
      assert(bytes.equals(readFileSync(join(lab,path.replace(/^lib\//,"libs/")))),"Original HTTPS input mismatch: "+path);
    }
    assert.deepEqual(libraries.filter(name=>name.startsWith("libynx")).sort(),[runtime,"libynx_lab_runtime.so",custody]);
  }else{
    assert(!pkg[3].endsWith("-custody-lab"));
    assert(!entries.some(name=>name.startsWith("assets/isolated-")),"Observer assets");
    assert.deepEqual(libraries.filter(name=>name.startsWith("libynx")).sort(),[runtime,custody]);
  }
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
    runtimeSha256:digest,custodySha256:await sha(consumer),needed,
    installed:false,deviceApprovalVerified:false};
}

async function main([input,original,ndk,tools,variant,...rest]) {
  assert(input && original && ndk && tools && (["debug","release"].includes(variant) && !rest.length || variant==="custodyLab" && rest.length===1 && rest[0]),
    "Expected APK or output directory, Core shared library, NDK, build-tools, debug|release");
  assert(lstatSync(original).isFile()&&basename(original)===runtime);
  assert.equal(await sha(original),digest,"Core input does not match the pinned Android runtime");
  const prebuilt = process.platform==="darwin"?"darwin-x86_64":"linux-x86_64";
  const readelf = join(ndk,"toolchains","llvm","prebuilt",prebuilt,"bin","llvm-readelf");
  const snapshots = [];
  for(const apk of packages(resolve(input))){
    const work = mkdtempSync(join(tmpdir(),"ynx-apk-runtime-"));
    try { snapshots.push(await check(apk,readelf,join(tools,"aapt"),variant,work,rest[0])); }
    finally { rmSync(work,{recursive:true,force:true}); }
  }
  assert.equal(await sha(original),digest,"Core input changed during verification");
  console.log(JSON.stringify(snapshots));
}

if(process.argv[1] && process.argv[1]!=="-" && fileURLToPath(import.meta.url)===realpathSync(process.argv[1])){
  await main(process.argv.slice(2));
}
