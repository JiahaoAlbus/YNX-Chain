import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";

const read=(path:string)=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const config={port:41706,nativeGenesisHash:"a".repeat(64),cometGenesisSHA256:"b".repeat(64),migrationStateHash:"c".repeat(64)};
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)+"\n");
const sha=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");

test("independent generator output can bind only the test port and three original hashes",async()=>{
  const {directBinding}=await import(new URL("../scripts/prepare-direct-ledger.mjs",import.meta.url).href);
  const bytes=encode(config);
  const binding=directBinding(bytes,sha(bytes));
  assert.equal(binding.split("\n")[0],"41706");
  assert.equal(binding.split("\n")[1],config.nativeGenesisHash+config.cometGenesisSHA256+config.migrationStateHash);
  assert.throws(()=>directBinding(encode({...config,port:41707}),sha(bytes)),/digest mismatch/);
  for(const partial of [{port:80},{port:65536},{port:"41706"},{host:"127.0.0.1"},{nativeGenesisHash:"0".repeat(64)},
      {cometGenesisSHA256:null},{migrationStateHash:"A".repeat(64)}]){
    const bad=encode({...config,...partial});
    assert.throws(()=>directBinding(bad,sha(bad)));
  }
});

test("38 isolates emulator HTTP from host choice, classic ADB sockets, signing, intents and backups",()=>{
  const manifest=read("android/app/src/direct/AndroidManifest.xml");
  assert.match(manifest,/android:allowBackup="false"/);
  assert.match(manifest,/intent-filter tools:node="removeAll"/);
  assert.doesNotMatch(manifest,/BROWSABLE|VIEW/);
  const security=read("android/app/src/direct/res/xml/ledger_network.xml");
  assert.match(security,/<base-config cleartextTrafficPermitted="false">[^]*<trust-anchors\/>/);
  const faucet=read("modules/ynx-faucet-transport/android/src/main/java/com/ynxweb4/faucettransport/YnxFaucetTransportModule.kt");
  assert.match(faucet,/PRODUCTION_ENABLED && appContext\.reactContext\?\.packageName == "com\.ynxweb4\.wallet"/);
  assert.match(faucet,/if \(!productionHost\(\)\) throw TransportException/);
  assert.match(faucet,/"productionEnabled" to productionHost\(\)/);
  const transport=read("android/app/src/direct/java/com/ynxweb4/wallet/LabTransport.kt");
  assert.match(transport,/InetAddress.getByAddress\(byteArrayOf\(10, 0, 2, 2\)\)/);
  assert.match(transport,/Socket\(Proxy.NO_PROXY\)/);
  assert.match(transport,/context.assets.open\("isolated-ledger.txt"\)/);
  assert.doesNotMatch(transport,/LocalSocket|URL\(|ReactMethod|Intent\(/);
  const runtime=read("android/app/src/direct/jni/runtime.c");
  assert.match(runtime,/dlopen\("libynx_artifact_release.so"/);
  assert.doesNotMatch(runtime,/YNX\w+Sign|YNX\w+V2\(/);
  const reader=read("android/app/src/observerCommon/java/com/ynxweb4/wallet/LedgerObserver.kt");
  assert.equal(reader.match(/@ReactMethod/g)?.length,1);
  assert.match(reader,/fun observe\(owner: String, promise: Promise\)/);
  assert.match(reader,/GET \$path HTTP\/1\.0/);
  const gradle=read("android/app/build.gradle");
  assert.match(gradle,/direct \{\s+applicationIdSuffix "\.observer"/);
  assert.doesNotMatch(gradle,/directImplementation|direct\.java\.srcDir 'src\/withCustody/);
});
