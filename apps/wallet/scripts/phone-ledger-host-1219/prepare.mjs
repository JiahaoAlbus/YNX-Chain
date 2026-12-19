// Physical-device laboratory only. Never a release endpoint, authority or user key.
import assert from "node:assert/strict";
import {constants as C,openSync,fstatSync,readFileSync,closeSync,mkdirSync,
  realpathSync,lstatSync,writeFileSync} from "node:fs";
import {createHash,createPublicKey,createPrivateKey,X509Certificate} from "node:crypto";
import {networkInterfaces} from "node:os";
import {isIP} from "node:net";
import {execFileSync} from "node:child_process";
import {join,dirname,resolve} from "node:path";
import {deviceAddress,deviceInputs} from "../direct-device-1219/prepare.mjs";
import {directBinding} from "../prepare-direct-ledger.mjs";

const hash=x=>createHash("sha256").update(x).digest("hex");
const publicKey=k=>k.export({type:"spki",format:"der"});
const openssl="/opt/homebrew/opt/openssl@3/bin/openssl";

function privateDirectory(root) {
  assert.equal(root,resolve(root));
  assert.equal(realpathSync.native(root),root);
  const st=lstatSync(root);
  assert(st.isDirectory() && st.uid===process.getuid() && (st.mode&0o7777)===0o700);
}
function bounded(file,max,secret=false) {
  const fd=openSync(file,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK);
  try {
    const st=fstatSync(fd);
    assert(st.isFile() && st.size>0 && st.size<=max);
    if(secret)assert(st.uid===process.getuid() && st.nlink===1 && (st.mode&0o7777)===0o600);
    const data=readFileSync(fd);
    assert.equal(data.length,st.size);
    return data;
  }finally{closeSync(fd);}
}
export function addressOf(iface, all=networkInterfaces()) {
  assert(/^en[0-9]{1,3}$/.test(iface) && Object.hasOwn(all,iface),"Expected one local lab link");
  const addresses=all[iface].filter(a=>a.family==="IPv4"&&!a.internal);
  assert.equal(addresses.length,1,"Select an interface with one address");
  const {address:host,cidr}=addresses[0];
  assert(cidr && cidr.startsWith(host+"/"));
  const prefix=cidr.split("/")[1];
  assert.equal(cidr,host+"/"+prefix);
  deviceAddress(host,prefix);
  return {host,prefix};
}
export function isPeer(row,peer) {
  if(isIP(peer)!==4||row.host===peer)return false;
  try {
    const first=deviceAddress(row.host,row.prefix).readUInt32BE();
    const second=deviceAddress(peer,row.prefix).readUInt32BE();
    return (first >>> (32-Number(row.prefix)))===(second >>> (32-Number(row.prefix)));
  }catch{return false;}
}
export function prepare(config,pin,iface,root) {
  assert(process.getuid()>0 && process.getuid()===process.geteuid() && process.umask()===0o077);
  assert.equal(root,resolve(root));privateDirectory(dirname(root));
  const {host,prefix}=addressOf(iface);
  const ledger=bounded(config,1024);
  directBinding(ledger,pin);
  const environment={PATH:"/usr/bin:/bin",LANG:"C",OPENSSL_CONF:"/dev/null"};
  const settings={env:environment,timeout:15000,stdio:["ignore","pipe","pipe"],maxBuffer:8192};
  assert.match(execFileSync(openssl,["version"],settings).toString(),/^OpenSSL 3\.6\.4 /);
  mkdirSync(root,{mode:0o700});
  const key=join(root,"server.pem"),cert=join(root,"server.der"),out=join(root,"ledger.json");
  writeFileSync(out,ledger,{mode:0o600,flag:"wx",flush:true});
  // Dedicated host HTTPS key only. No use as an application or identity issuer.
  execFileSync(openssl,["req","-new","-newkey","ec","-pkeyopt","ec_paramgen_curve:P-256",
    "-x509","-sha256","-noenc","-keyout",key,"-outform","DER","-out",cert,"-days","1",
    "-subj","/CN="+host,"-addext","basicConstraints=critical,CA:FALSE",
    "-addext","keyUsage=critical,digitalSignature","-addext","extendedKeyUsage=serverAuth",
    "-addext","subjectAltName=IP:"+host],settings);
  const certPin=hash(bounded(cert,4096));
  const {receipt}=deviceInputs([out,pin,cert,certPin,host,prefix]);
  const record=Buffer.from(JSON.stringify({version:1,iface,receipt})+"\n");
  writeFileSync(join(root,"review.json"),record,{flag:"wx",mode:0o600,flush:true});
  const digest=hash(record);
  const checked=loadHost(root,digest);
  assert.deepEqual(checked.receipt,receipt);
  return {reviewSHA256:digest,deploymentSHA256:receipt.deploymentSHA256,
    expiresAt:new Date(receipt.expires).toISOString(),bound:false,authorized:false};
}

export function loadHost(root,digest){
  assert(process.getuid()>0 && process.getuid()===process.geteuid());
  privateDirectory(root);
  const raw=bounded(join(root,"review.json"),4096,true);
  assert.equal(hash(raw),digest);
  const {version,iface,receipt}=JSON.parse(raw);
  assert.equal(version,1);
  const {host,prefix}=addressOf(iface);
  const config=join(root,"ledger.json"),leaf=join(root,"server.der");
  const inputs=[config,receipt.configSHA256,leaf,receipt.leafSHA256,host,prefix];
  const verified=deviceInputs(inputs);
  assert.deepEqual(verified.receipt,receipt);
  const x=new X509Certificate(verified.der);
  function withKey(consume) {
    privateDirectory(root);
    const keyBytes=bounded(join(root,"server.pem"),2048,true);
    try {
      assert(publicKey(createPublicKey(createPrivateKey(keyBytes))).equals(publicKey(x.publicKey)));
      return consume(keyBytes);
    } finally {keyBytes.fill(0);}
  }
  withKey(()=>{});
  const row={host,prefix};
  return {receipt,inputs,row,withKey,cert:x.toString(),
    checkAddress:()=>assert.deepEqual(addressOf(iface),row)};
}

if (import.meta.main) {
  try{
    assert.equal(process.argv.length,6);
    console.log(JSON.stringify(prepare(...process.argv.slice(2))));
  }catch(e){
    console.error(JSON.stringify({error:"PHONE_TLS_PREPARE_FAILED",cause:e.code??"CHECK",bound:false}));
    process.exitCode=1;
  }
}
