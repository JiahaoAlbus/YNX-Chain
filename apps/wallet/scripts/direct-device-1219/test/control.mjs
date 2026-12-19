// Run with independently supplied public device-lab samples only. No listener,
// HTTP, key, Android launch, clock substitution or authority is involved.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdirSync, mkdtempSync,readFileSync,symlinkSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {deviceAddress,deviceInputs,labAssets,prepareDevice,verifyDeviceAssets,verifyDeviceDex} from "../prepare.mjs";

const args=process.argv.slice(2);
const original=deviceInputs(args);
const {host,prefix,port,record,binding,der,receipt,spki}=original;
const base=fileURLToPath(new URL("../build/",import.meta.url));
mkdirSync(base,{recursive:true});
const temp=mkdtempSync(join(base,"control."));
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const replace=(index,v)=>args.map((a,i)=>i===index?v:a);
const request=args=>deviceInputs(args);

test("fixed public inputs, sole host and issued generation",()=>{
  assert(host===args[4] && prefix===Number(args[5]) && Number(binding.split("\n")[0])+1===port);
  assert(!receipt.endpointContacted&&!receipt.deviceApprovalVerified);
  assert(receipt.issued<=Date.now()&&receipt.expires>Date.now()&&receipt.expires-receipt.issued<=86400000);
  const out=join(temp,"generated");
  assert.deepEqual(prepareDevice(args,out),receipt);
  assert.deepEqual(prepareDevice(args,out),receipt);
  assert.equal(readFileSync(join(out,"java/DeviceDeployment.kt"),"utf8"),original.kotlin);
  assert.deepEqual(readFileSync(join(out,"assets/isolated-leaf.der")),der);
  assert.equal(readFileSync(join(out,"assets/isolated-leaf.sha256"),"utf8"),spki);
  writeFileSync(join(out,"java/DeviceDeployment.kt"),"invalid");
  assert.throws(()=>prepareDevice(args,out));
  assert.equal(readFileSync(join(out,"java/DeviceDeployment.kt"),"utf8"),"invalid");
});
test("no emulator alias, public URL, non-canonical address, masks or wildcard hosts",()=>{
  for(const ip of ["192.168.1.1","10.1.0.2","172.16.0.9","172.31.255.253"])
    for(let p=24;p<=30;p++)assert.equal(deviceAddress(ip,String(p)).length,4);
  for(const ip of ["127.0.0.1","0.0.0.0","192.168.1.0","192.168.1.255","10.0.2.2","172.15.1.2","172.32.1.2",
    "169.254.1.1","224.0.0.1","100.64.2.1","192.0.2.1","8.8.8.8","10.2.03.1","10.2.3.5:443","192.168.1.3",
    "10.2.3.4","10.1.2.2\n","::1","::ffff:192.168.1.1","https://10.1.2.3","10.0.0.1/24"])
    assert.throws(()=>deviceAddress(ip,"30"));
  for(const n of ["23","31","32","024","/24",24,"24\n"])assert.throws(()=>deviceAddress(host,n));
});
test("independent digest, self-signature and SAN required even on parseable material",()=>{
  for(const i of [1,3])assert.throws(()=>request(replace(i,"f".repeat(64))));
  assert.throws(()=>request(replace(4,host==="192.168.2.1"?"192.168.2.2":"192.168.2.1")));
  const modified=Buffer.from(der); modified[modified.length-1]^=1;
  const path=join(temp,"damaged.der");
  writeFileSync(path,modified);
  assert.throws(()=>request([args[0],args[1],path,hash(modified),host,args[5]]));
  const alias=join(temp,"alias.der");symlinkSync(args[2],alias);
  assert.throws(()=>request(replace(2,alias)));
  const bad=join(temp,"wrong-config.json");
  const config=JSON.parse(readFileSync(args[0]));
  for(const changed of [{...config,port:1234},{...config,nativeGenesisHash:"0".repeat(64)},{...config,endpoint:host}]){
    const bytes=Buffer.from(JSON.stringify(changed)+"\n");
    writeFileSync(bad,bytes);
    assert.throws(()=>request([bad,hash(bytes),...args.slice(2)]));
  }
});
test("APK contracts reject changed public inputs, repeated markers and stale subnet",()=>{
  const rows=[der,Buffer.from(spki),Buffer.from(binding)];
  const get=name=>rows[labAssets.indexOf(name)];
  assert.deepEqual(verifyDeviceAssets(args,labAssets,get),receipt);
  for(const bad of labAssets)assert.throws(()=>verifyDeviceAssets(args,labAssets,n=>bad===n?Buffer.alloc(1):get(n)));
  assert.throws(()=>verifyDeviceAssets(args,[...labAssets,labAssets[0]],get));
  // Synthetic marker bytes test the extractor contract; not an APK witness.
  const dex=Buffer.from("prefix\0"+record+"\0");
  assert.deepEqual(verifyDeviceDex(args,["classes2.dex"],()=>dex),receipt);
  assert.throws(()=>verifyDeviceDex(args,["classes.dex"],()=>Buffer.alloc(0)));
  assert.throws(()=>verifyDeviceDex(args,["classes.dex","classes2.dex"],()=>dex));
  assert.throws(()=>verifyDeviceDex(args,["classes.dex"],()=>Buffer.from(record.replace("|"+prefix+"|","|31|")+"\0")));
});
