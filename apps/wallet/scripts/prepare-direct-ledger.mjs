// Direct QA only. The deployment file and its independently checked digest
// come from the local four-validator generator, never from the HTTP endpoint.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash, X509Certificate} from "node:crypto";
import {lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from "node:fs";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const v2="libynx_artifact_release";
const soSHA="d9c1910bd22dde95bae01dc6e876f8831350027fc0027a050c0c0ed49ac08034";
const headerSHA="13772f593399dd6fd042150c07f3eb3437eb7f8539152f664aaba0195974d9ae";
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
function checked(file,hash,limit){
  const stat=lstatSync(file);
  assert.ok(stat.isFile() && stat.size>0 && stat.size<=limit,"Expected a bounded regular file");
  const bytes=readFileSync(file);
  assert.equal(sha(bytes),hash,"Source digest mismatch");
  return bytes;
}

export function directBinding(bytes,expected){
  assert.equal(sha(bytes),expected,"Deployment digest mismatch");
  const {port,nativeGenesisHash,cometGenesisSHA256,migrationStateHash}=JSON.parse(bytes);
  assert.ok(Number.isSafeInteger(port)&&port>=1024&&port<=65535,"Invalid lab port");
  const fields=[nativeGenesisHash,cometGenesisSHA256,migrationStateHash];
  for(const field of fields)assert.ok(typeof field==="string"&&/^[0-9a-f]{64}$/.test(field)&&!/^0+$/.test(field),"Invalid independent lab pin");
  // Admit only a canonical generator output without URLs or extra fields.
  const wire=JSON.stringify({port,nativeGenesisHash,cometGenesisSHA256,migrationStateHash})+"\n";
  assert.ok(Buffer.from(wire).equals(bytes),"Unexpected lab configuration");
  return [port,fields.join(""),soSHA,""].join("\n");
}

// Only the Android Emulator host alias is eligible for this isolated leaf.
// No supplied URL, private key, root CA or production trust record is accepted.
export function emulatorTLS(bytes,expected) {
  assert.equal(sha(bytes),expected,"Unexpected lab certificate");
  const leaf=new X509Certificate(bytes);
  assert.ok(bytes.equals(leaf.raw) && !leaf.ca && leaf.subjectAltName==="IP Address:10.0.2.2");
  assert.ok(leaf.verify(leaf.publicKey) && leaf.checkIP("10.0.2.2")==="10.0.2.2");
  assert.ok(Date.parse(leaf.validFrom)<=Date.now() && Date.now()<Date.parse(leaf.validTo));
  assert.ok(Date.parse(leaf.validTo)-Date.parse(leaf.validFrom)<=7*86400000);
  assert.ok(leaf.keyUsage?.includes("1.3.6.1.5.5.7.3.1"));
  return sha(leaf.publicKey.export({type:"spki",format:"der"}));
}

function prepare([config,digest,runtime,ndk,destination,architecture,...tls]){
  assert.ok(config && digest && runtime && ndk && destination,"Supply ynxLabConfig, ynxLabConfigSha256 and ynxLabRuntime");
  assert.equal(architecture,"arm64-v8a","Direct QA requires -PreactNativeArchitectures=arm64-v8a");
  const binding=directBinding(checked(config,digest,1024),digest);
  const files=["isolated-ledger.txt"];
  let cert,spki;
  if(tls.length){
    assert.equal(tls.length,2);
    assert.ok(tls[0]&&tls[1],"Supply an independent emulator DER leaf and digest");
    cert=checked(tls[0],tls[1],4096);
    spki=emulatorTLS(cert,tls[1]);
    files.push("isolated-leaf.der","isolated-leaf.sha256");
    assert.ok(Number(binding.split("\n")[0])<65535);
  }
  const library=checked(join(runtime,v2+".so"),soSHA,8*1024*1024);
  checked(join(runtime,v2+".h"),headerSHA,8192);
  const tools=join(ndk,"toolchains/llvm/prebuilt",process.platform==="darwin"?"darwin-x86_64":"linux-x86_64","bin");
  const libs=join(destination,"libs","arm64-v8a"),assets=join(destination,"assets");
  mkdirSync(libs,{recursive:true});mkdirSync(assets,{recursive:true});
  const image=join(libs,v2+".so"),loader=join(libs,"libynx_lab_runtime.so");
  for(const [directory,names] of [[join(destination,"libs"),["arm64-v8a"]],[libs,[v2+".so","libynx_lab_runtime.so"]],[assets,files]]){
    assert.ok(lstatSync(directory).isDirectory());
    for(const name of readdirSync(directory))assert.ok(names.includes(name)&&!lstatSync(join(directory,name)).isSymbolicLink(),"Unexpected staging entry");
  }
  writeFileSync(image,library);
  const source=fileURLToPath(new URL("../android/app/src/direct/jni/runtime.c",import.meta.url));
  execFileSync(join(tools,"aarch64-linux-android24-clang"),["-Wall","-Werror","-O2","-fPIC","-shared","-Wl,-z,max-page-size=16384","-Wl,-soname,libynx_lab_runtime.so","-Wl,--no-undefined",source,"-ldl","-o",loader]);
  for(const path of [image,loader]){
    const elf=execFileSync(join(tools,"llvm-readelf"),["-h","-l","-d","--wide",path],{encoding:"utf8"});
    assert.match(elf,/Machine:\s+AArch64/);
    const load=elf.split("\n").filter(line=>/^\s+LOAD\s+/.test(line));
    assert.ok(load.length>0 && load.every(line=>/\s0x4000$/.test(line)),"Expected 16 KiB ELF segments");
  }
  const symbols=execFileSync(join(tools,"llvm-nm"),["-D","--defined-only",image],{encoding:"utf8"}).split("\n").map(line=>line.split(" ").at(-1));
  for(const symbol of ["YNXTransactionBatchReadOriginalV2","YNXAuthSourceStatementVerifyV2","YNXTransactionBatchSignOnceV2"])
    assert.equal(symbols.filter(s=>s===symbol).length,1,"Missing required V2 symbol: "+symbol);
  writeFileSync(join(assets,"isolated-ledger.txt"),binding);
  if(cert){
    writeFileSync(join(assets,"isolated-leaf.der"),cert);
    writeFileSync(join(assets,"isolated-leaf.sha256"),spki);
    console.log("Emulator HTTPS SPKI",spki);
  }
  console.log("Read-only QA deployment",digest,"Android V2 runtime",soSHA);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))prepare(process.argv.slice(2));
