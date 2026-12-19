// Dedicated deviceLab build inputs. This module never binds or connects a socket.
import assert from "node:assert/strict";
import {X509Certificate,createHash} from "node:crypto";
import {constants,openSync,closeSync,fstatSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {directBinding} from "../prepare-direct-ledger.mjs";
import {labAssets} from "../direct-ledger-1219/verify.mjs";
export {labAssets};

const hash = b => createHash("sha256").update(b).digest("hex");
const pin = v => assert(typeof v==="string" && /^[a-f0-9]{64}$/.test(v) && !/^0+$/.test(v),"Missing public pin");

function read(path,limit) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    assert(stat.isFile()&&stat.size>0&&stat.size<=limit,"Invalid public input size");
    const b=readFileSync(fd);
    assert.equal(b.length,stat.size);
    return b;
  } finally {closeSync(fd);}
}

export function deviceAddress(host, prefix) {
  assert(typeof host==="string" && typeof prefix==="string" && /^(2[4-9]|30)$/.test(prefix),"Expected prefix 24..30");
  const a=host.split(".").map(Number);
  assert(a.length===4 && a.every(b=>Number.isInteger(b)&&b>=0&&b<=255) && a.join(".")===host,"Expected canonical IPv4");
  assert((a[0]===10 || a[0]===172 && a[1]>=16 && a[1]<=31 || a[0]===192 && a[1]===168) &&
    host!=="10.0.2.2","Expected private device lab address");
  const size=2**(32-Number(prefix));
  assert(a[3]%size!==0 && a[3]%size!==size-1,"Expected unicast host");
  return Buffer.from(a);
}

// Node exposes SAN / EKU, but not critical flags or the digitalSignature bit.
// Inspect only the definite-length X.509 v3 extensions of the parsed leaf.
function sequence(bytes) {
  let i=0;
  const fields=[];
  while(i<bytes.length) {
    const tag=bytes[i++];
    let n=bytes[i++];
    if(n>=128){
      const count=n-128;
      assert((count===1 || count===2)&&bytes[i]!==0);
      n=bytes.readUIntBE(i,count);
      assert(n>=128);
      i+=count;
    }
    assert(i+n<=bytes.length);
    fields.push({tag,value:bytes.subarray(i,i+n)});
    i+=n;
  }
  return fields;
}
function one(bytes,tag) {
  const fields=sequence(bytes);
  assert(fields.length===1&&fields[0].tag===tag);
  return fields[0].value;
}
function extensions(der,ip) {
  const [tbs,algorithm,sig]=sequence(one(der,0x30));
  assert(tbs.tag===0x30 && algorithm.tag===0x30 && algorithm.value.toString("hex")==="06082a8648ce3d040302" && sig.tag===3);
  const fields=sequence(tbs.value);
  assert(fields[0].tag===0xa0 && fields[2].tag===0x30 && fields[2].value.equals(algorithm.value));
  const ext=fields.at(-1);
  assert.equal(ext.tag,0xa3);
  const expected=new Map([
    ["551d13","3000"],              // basicConstraints: CA false
    ["551d0f","03020780"],          // digitalSignature only
    ["551d25","300a06082b06010505070301"], // serverAuth only
    ["551d11","30068704"+ip.toString("hex")],
  ]);
  const seen=new Set();
  for(const item of sequence(one(ext.value,0x30))){
    assert.equal(item.tag,0x30);
    const values=sequence(item.value);
    assert(values[0].tag===6 && (values.length===2 || values.length===3) && values.at(-1).tag===4);
    const oid=values[0].value.toString("hex");
    assert(!seen.has(oid)); seen.add(oid);
    const critical=values.length===3;
    if(critical)assert(values[1].tag===1 && values[1].value.toString("hex")==="ff");
    if(oid==="551d13"||oid==="551d0f")assert(critical,"Missing critical certificate constraint");
    if(expected.has(oid)){
      assert.equal(values.at(-1).value.toString("hex"),expected.get(oid),"Unexpected device certificate constraint");
      expected.delete(oid);
    } else assert(!critical && (oid==="551d0e"||oid==="551d23"),"Unexpected device certificate extension");
  }
  assert.equal(expected.size,0,"Missing device certificate extension");
}

export function deviceInputs(args) {
  const [config,configSHA256,file,leafSHA256,host,prefix]=args;
  assert(args.length===6&&args.every(s=>typeof s==="string"&&s),"Expected config configSHA256 leafDER leafSHA256 host prefix");
  pin(configSHA256); pin(leafSHA256);
  const ip=deviceAddress(host,prefix);
  const binding=directBinding(read(config,1024),configSHA256);
  const [gateway,pins,coreSHA256]=binding.split("\n");
  const port=Number(gateway)+1;
  assert(port>=38013&&port<=47992,"Port outside lab range");
  const der=read(file,4096);
  assert.equal(hash(der),leafSHA256,"Device leaf digest mismatch");
  const leaf=new X509Certificate(der);
  assert(leaf.raw.equals(der)&&!leaf.ca&&leaf.subject===leaf.issuer&&leaf.checkIP(host)===host&&
    leaf.subjectAltName==="IP Address:"+host,"Expected one self-issued device IP leaf");
  assert(leaf.publicKey.asymmetricKeyType==="ec"&&leaf.publicKey.asymmetricKeyDetails.namedCurve==="prime256v1"&&
    leaf.verify(leaf.publicKey),"Expected self-signed P-256");
  extensions(der,ip);
  const issued=Date.parse(leaf.validFrom),expires=Date.parse(leaf.validTo),now=Date.now();
  assert(issued<=now && now<expires && expires-issued<=86400000,"Invalid device lab interval");
  const spki=hash(leaf.publicKey.export({type:"spki",format:"der"}));
  const record=["YNX-ANDROID-DEVICE-LAB/v1",host,prefix,port,issued,expires,configSHA256,leafSHA256,spki,hash(binding)].join("|");
  const kotlin='package com.ynxweb4.wallet\n\ninternal object DeviceDeployment {\n    const val RECORD = "'+record+'"\n}\n';
  const receipt={host,prefix:Number(prefix),port,issued,expires,configSHA256,leafSHA256,spki,coreSHA256,
    nativeGenesisHash:pins.slice(0,64),cometGenesisSHA256:pins.slice(64,128),migrationStateHash:pins.slice(128),
    deploymentSHA256:hash(record),endpointContacted:false,deviceApprovalVerified:false};
  return {binding,der,spki,host,prefix:Number(prefix),port,kotlin,record,receipt};
}

export function verifyDeviceAssets(args,entries,extract) {
  const {receipt,binding,der,spki}=deviceInputs(args);
  const expected=[der,Buffer.from(spki),Buffer.from(binding)];
  assert.deepEqual(entries.filter(n=>n.startsWith("assets/isolated-")).sort(),labAssets);
  for(const [i,path] of labAssets.entries())assert(expected[i].equals(extract(path)),"Different device asset "+path);
  return receipt;
}

export function verifyDeviceDex(args,entries,extract) {
  const {receipt,record}=deviceInputs(args);
  const marker=Buffer.from("YNX-ANDROID-DEVICE-LAB/v1|");
  let count=0;
  for(const name of entries.filter(n=>/^classes(?:[2-9]|[1-9][0-9]+)?\.dex$/.test(n))) {
    const bytes=extract(name);
    for(let at=bytes.indexOf(marker);at!==-1;at=bytes.indexOf(marker,at+marker.length)){
      assert(bytes.subarray(at,at+record.length+1).equals(Buffer.from(record+"\0")),"Unexpected compiled deployment");
      count++;
    }
  }
  assert.equal(count,1,"Missing or ambiguous compiled device deployment");
  return receipt;
}

export function prepareDevice(args,out) {
  const {kotlin,der,spki,receipt}=deviceInputs(args);
  assert(out);
  const dirs={java:{"DeviceDeployment.kt":Buffer.from(kotlin)},
    assets:{"isolated-leaf.der":der,"isolated-leaf.sha256":Buffer.from(spki)}};
  const exists=lstatSync(out,{throwIfNoEntry:false});
  if(!exists)mkdirSync(out,{recursive:true});
  assert(lstatSync(out).isDirectory());
  const fresh=!readdirSync(out).length;
  if(!fresh)assert.deepEqual(readdirSync(out).sort(),Object.keys(dirs).sort(),"Use a dedicated output directory");
  for(const [name,files] of Object.entries(dirs)){
    const path=join(out,name);
    if(fresh)mkdirSync(path);
    assert(lstatSync(path).isDirectory());
    if(!fresh)assert.deepEqual(readdirSync(path).sort(),Object.keys(files).sort());
    for(const [n,b] of Object.entries(files)){
      const file=join(path,n);
      if(fresh)writeFileSync(file,b,{flag:"wx"});
      assert(b.equals(read(file,4096)),"Changed deployment requires a fresh output directory");
    }
  }
  return receipt;
}

if(process.argv[1]&&process.argv[1]!=="-"&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  assert.equal(process.argv.length,9,"Expected six independently reviewed inputs plus dedicated output");
  console.log(JSON.stringify(prepareDevice(process.argv.slice(2,8),process.argv[8])));
}
