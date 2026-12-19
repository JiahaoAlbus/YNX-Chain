import {TLSSocket} from 'node:tls';
import {verifyLeaf,authority as name} from './leaf.mjs';
import {createHash} from 'node:crypto';
import {dirname,join} from 'node:path';
import fs from 'node:fs';
import {GatewayAdmissionController} from './src/gateway-admission.js';
import {bindCurrentRoutesDATA,bindFirstFinalDATA} from './src/select.mjs';
import {canonicalJSON} from './src/canonical.js';
import {refuse,relay} from './transport.mjs';

const path='/v1/auth-identity/source-current';
const base='/Library/Application Support/YNX Wallet QA/CurrentIngress';
const release=join(base,'release');
const sha=x=>createHash('sha256').update(x).digest('hex');
function requireTrue(v,code){if(!v)throw Object.assign(Error(code),{code});}
function protectedPath(file){
  requireTrue(fs.realpathSync(file)===file,'INGRESS_LAYOUT');
  for(let dir=dirname(file);;dir=dirname(dir)){
    const s=fs.lstatSync(dir);
    requireTrue(s.uid===0&&s.isDirectory()&&!(s.mode&0o022),'INGRESS_OWNER');
    if(dir==='/')break;
  }
}
function fixed(file,max=2048,mode=0o444){
  protectedPath(file);
  const s=fs.lstatSync(file,{bigint:true});
  requireTrue(s.uid===0n&&s.gid===0n&&s.isFile()&&s.nlink===1n&&
    (s.mode&0o7777n)===BigInt(mode)&&s.size>0n&&s.size<=BigInt(max),'INGRESS_FILE');
  const raw=fs.readFileSync(file),a=fs.lstatSync(file,{bigint:true});
  requireTrue(a.dev===s.dev&&a.ino===s.ino&&a.ctimeNs===s.ctimeNs&&BigInt(raw.length)===s.size,'INGRESS_CHANGED');
  const digest=sha(raw);
  return {raw,digest,version:[s.dev,s.ino,s.ctimeNs,digest].join(':')};
}
function releaseStamp(){
  const items=[];
  function walk(rel){
    const current=join(release,rel);
    for(const name of fs.readdirSync(current).sort()){
      const child=join(rel,name),file=join(release,child),s=fs.lstatSync(file);
      if(s.isDirectory())walk(child);
      else{
        const data=fixed(file,128*1024);
        items.push([child,data.raw.length,data.digest]);
      }
    }
  }
  walk('');
  return sha(JSON.stringify(items));
}
function utf8(file){
  const raw=file.raw.toString();
  requireTrue(Buffer.from(raw).equals(file.raw),'INGRESS_ENCODING');
  return raw;
}
function load(){
  requireTrue(process.getuid()!==0&&process.getuid()===process.geteuid()&&
    import.meta.dirname===release,'INGRESS_INSTALLATION_REQUIRED');
  const binary=join(base,'node');
  requireTrue(process.platform==='darwin'&&process.arch==='arm64'&&process.execPath===binary&&
    fixed(binary,135464168,0o555).digest==='af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd',
    'INGRESS_RUNTIME');
  const review=join(base,'ingress-decision.json'),path=join(base,'routes.json');
  const decision=fixed(review),map=fixed(path),raw=utf8(decision),rawMap=utf8(map);
  const {version,approved,uid,releaseSHA256,routesSHA256,endpointSPKI}=JSON.parse(raw);
  requireTrue(version==='YNX-WALLET-CURRENT-INGRESS/v1'&&approved===true&&uid===process.getuid()&&
    ![481,482,483,484,485].includes(uid)&&releaseSHA256===releaseStamp()&&routesSHA256===map.digest&&
    raw===canonicalJSON({version,approved,uid,releaseSHA256,routesSHA256,endpointSPKI}),'INGRESS_REVIEW');
  const select=JSON.parse(rawMap).version==='YNX-WALLET-FINAL-FIRST/v1'?bindFirstFinalDATA:bindCurrentRoutesDATA;
  const bound=select(rawMap,routesSHA256,endpointSPKI);
  return {bound,endpointSPKI,recheck(){
    requireTrue(uid===process.geteuid()&&uid===process.getuid()&&
      fixed(review).version===decision.version&&fixed(path).version===map.version,'INGRESS_WITHDRAWN');
  }};
}

function validRequest(req,res,spki){
  const s=req.socket,h=req.headersDistinct;
  const only=(k,v)=>h[k]?.length===1&&h[k][0]===v;
  if(!(s instanceof TLSSocket)||s.encrypted!==true||s.servername!==name||s.destroyed||
    s!==res.socket||req.httpVersion!=='1.1'||req.method!=='GET'||req.aborted||
    !only('host',name)||!only('accept','application/json')||!only('cache-control','no-store')||
    Object.keys(h).some(k=>!['host','connection','accept','cache-control'].includes(k))||
    (h.connection&&!only('connection','close'))||req.url.length!==path.length+16+64+43)return false;
  return verifyLeaf(s.getCertificate()?.raw,spki);
}

// Called synchronously before any URL normalization by the existing HTTPS
// server. Return false only outside the existing source-current namespace.
export function handlesCurrent(url){
  if(typeof url!=='string')return true;
  if(url.startsWith(path))return true;
  try{
    const raw=new URL(url,'https://'+name).pathname;
    return raw.startsWith(path)||new URL(decodeURIComponent(raw),'https://'+name).pathname.startsWith(path);
  }catch{return true;}
}
let used=false;
export function acquireCurrentIngress(){
  requireTrue(!used,'INGRESS_ALREADY_OPENED');
  const {bound,endpointSPKI,recheck}=load();
  used=true;
  const limit=new GatewayAdmissionController(),jobs=new Set();
  const drained=Promise.withResolvers();
  let retired=false,closed=false;
  function retire(){
    if(retired)return;
    retired=true;
    clearInterval(poll);
    bound.retire();
    for(const job of jobs)job.abort();
    if(!jobs.size)drained.resolve();
  }
  function current(){
    requireTrue(!retired&&!closed,'INGRESS_RETIRED');
    try{recheck();}catch(err){retire();throw err;}
  }
  const poll=setInterval(()=>{try{current();}catch{}},500);
  poll.unref();
  return Object.freeze({
    route(req,res){
      if(!handlesCurrent(req.url))return false;
      let lease;
      try{
        current();
        if(!validRequest(req,res,endpointSPKI)){refuse(res,400);return true;}
        const check=()=>{
          current();
          if(!validRequest(req,res,endpointSPKI))return;
          return bound.select(req.method,req.url);
        };
        const role=check();
        lease=limit.enter(req.socket.remoteAddress);
        if(!lease.ok){refuse(res,lease.status);return true;}
        relay(jobs,req,res,{release(){
          lease.release();
          if(retired&&!jobs.size)drained.resolve();
        }},role,check);
      }catch(err){
        if(lease?.ok)lease.release();
        if(err?.code==='DEVICE_ROUTE_EXPIRED')retire();
        refuse(res,err?.code==='DEVICE_ROUTE_UNKNOWN'?404:err?.code==='DEVICE_ROUTE_INPUT'?400:503);
      }
      return true;
    },
    retire,
    join(){requireTrue(retired,'INGRESS_NOT_RETIRED');return drained.promise;},
    close(){requireTrue(retired&&!jobs.size&&!closed,'INGRESS_NOT_DRAINED');closed=true;}
  });
}

// Install as the sole request callback of the existing owner, never as an
// additional listener. Even unavailable/withdrawn routes stay reserved.
export function bindCurrentHandler(previous){
  requireTrue(typeof previous==='function','INGRESS_PREVIOUS_HANDLER_REQUIRED');
  let current,unavailable;
  try{current=acquireCurrentIngress();}
  catch(e){
    unavailable=/^((INGRESS|DEVICE)_[A-Z_]+|ENOENT)$/.test(e?.code)?e.code:'INGRESS_UNAVAILABLE';
  }
  return Object.freeze({
    startupFailure:unavailable,
    request(req,res){
      if(!handlesCurrent(req.url))return previous.call(this,req,res);
      if(!current||!current.route(req,res))refuse(res);
    },
    async withdraw(){
      if(!current)return;
      current.retire();
      await current.join();
      current.close();
    }
  });
}
