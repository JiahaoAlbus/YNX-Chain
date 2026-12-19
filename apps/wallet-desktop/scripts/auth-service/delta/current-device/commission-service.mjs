// Dedicated Wallet Device operator. No default selector, role key, caller-
// supplied identity or service activation. Build the slow SDK copy separately,
// before collecting a live role snapshot. Unapproved inputs produce no row.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {verifiedWalletReview,check,sha,file} from '../../commissioning/stage.mjs';
import {bytes,stamp,pinnedParent} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
import {DEVICE} from './scope.mjs';
import {deriveDeviceSelection} from './issuer-input.mjs';

const data={signed:false,approvedByTool:false,admitted:false,installed:false,started:false};
const pinned={
  source:'a5336c17f51039311c4601c28afd95c1f6e1b371bdb000acdefa525d252ea2e0',
  release:'ed7c601f3b5674219f1ef1b466e5d01523764baa2ab3a75a31a7b1768b4b0844',
  host:'b871d5fdaee141410b203f79f48a0eb7139cebd4940d318fbe5356c979f175e2',
  sdk:'765c0fd45a936b54d29065bb4a8c6e0141b272b6c34c0edeaa9bd92afd80e6cc'
};
const selector='packages/wallet-auth/src/original-auth-identity-source-current.js';
const rawFile=(root,name)=>join(root,'release',name);
const write=(path,b)=>fs.writeFileSync(path,b,{flag:'wx',mode:0o400});
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)&&!/^(0)+$/.test(x);
const badKey=(k,value)=>{check(k!=='__proto__'&&k!=='constructor'&&k!=='prototype','DEVICE_SERVICE_OBJECT');return value;};
function base(root){
 pinnedParent(root);
 check(resolve(root)===root&&fs.readdirSync(root).sort().join('|')==='host.mjs|release','DEVICE_SERVICE_TREE');
 bytes(join(root,'host.mjs'),pinned.host);
 const result=stamp(join(root,'release'));
 check(result.files===10435&&result.sha256===pinned.release,'DEVICE_SERVICE_RELEASE');
 return result;
}
export function prepareBase(source,out){
 pinnedParent(dirname(out));
 check(resolve(source)===source&&resolve(out)===out&&!out.startsWith(source+'/')&&!fs.existsSync(out),
   'DEVICE_SERVICE_LOCATION');
 const original=JSON.parse(bytes(join(source,'UNREGISTERED.json'),pinned.source));
 const facts=original.device;
 check(original.issued===false&&original.admitted===false&&original.activated===false&&
   facts.purpose===DEVICE&&facts.sdk.sha256===pinned.sdk&&facts.release.sha256===pinned.release&&
   facts.launchSHA256===pinned.host,'DEVICE_SERVICE_VERSION');
 const b=join(source,'device');
 // Never follow a link or hard-link an input to a writable candidate.
 const initial=stamp(join(b,'release'));
 check(initial.files===10435&&initial.sha256===pinned.release,'DEVICE_SERVICE_SOURCE');
 fs.mkdirSync(out,{mode:0o700});
 write(join(out,'host.mjs'),bytes(join(b,'host.mjs'),pinned.host));
 fs.cpSync(join(b,'release'),join(out,'release'),{recursive:true,force:false,errorOnExist:true,
    mode:fs.constants.COPYFILE_FICLONE});
 return {stage:'empty-device-backend',...base(out),...data};
}
export function holdApprovals(c,api){
 const held=[],paths=new Set();
 function read(pin,cap){
   check(pin&&typeof pin.path==='string'&&pin.path===resolve(pin.path)&&pin.uid===0&&pin.gid===0&&
     pin.mode===0o444&&Number.isSafeInteger(pin.bytes)&&pin.bytes>0&&pin.bytes<=cap&&digest(pin.sha256)&&
     !paths.has(pin.path),'DEVICE_SERVICE_PUBLIC_INPUT');
   for(let p=dirname(pin.path);;p=dirname(p)){
     const s=fs.lstatSync(p);
     check(s.isDirectory()&&s.uid===0&&!(s.mode&0o022),'DEVICE_SERVICE_PARENT');
     if(p==='/')break;
   }
   const h=api.holdFile(pin,{publicOriginal:true,max:cap});
   held.push(h);paths.add(pin.path);
   const raw=h.bytes,value=JSON.parse(raw.toString('utf8'),badKey);
   check(raw.equals(Buffer.from(c.canonical(value))),'DEVICE_SERVICE_FORMAT');
   return value;
 }
 return {read,assert(){for(const h of held)h.current();},close(){
   let first;
   for(const h of held.reverse())try{h.close();}catch(err){first??=err;}
   if(first)throw first;
 }};
}
function replaceEmpty(raw,table,entry,c){
 check(['admittedSourceServices','admittedSourceIssuance'].includes(table),'DEVICE_SERVICE_TABLE');
 for(const k of ['admittedSourceServices','admittedSourceIssuance'])
   check(raw.split('const '+k+'=Object.freeze([]);').length===2,'DEVICE_SERVICE_SELECTOR');
 // Serialize as JSON values, never as JavaScript fragments from the packet.
 const json=c.canonical([entry]);
 const insert='const '+table+'=Object.freeze(JSON.parse('+JSON.stringify(json)+'));';
 return raw.split('const '+table+'=Object.freeze([]);').join(insert);
}
function reread(raw,root){
 check(sha(file(join(root,'host.mjs')))===pinned.host&&
   raw.equals(file(rawFile(root,selector))),'DEVICE_SERVICE_INPUT_CHANGED');
}
export function protectedPin(api,path,approvalSHA){
 check(digest(approvalSHA)&&typeof path==='string'&&resolve(path)===path,'DEVICE_SERVICE_DECISION_REQUIRED');
 const original=fs.lstatSync(path);
 check(original.isFile()&&original.uid===0&&original.gid===0&&(original.mode&0o7777)===0o444&&
   original.nlink===1&&original.size>0&&original.size<=65536,'DEVICE_SERVICE_NO_OPERATOR');
 const ref=api.ref(path);
 check(ref.sha256===approvalSHA,'DEVICE_SERVICE_DIGEST');
 return ref;
}
// Re-reading a signed or interrupted operation uses read-issuer.mjs, never select().
// This command cannot resume, rename or replace an existing selection.
export function checkReleaseDecision(c,d){
 c.exact(d,['version','decision','purpose','serviceDigest','sdkDigest','packet','inputs','notBeforeMs','expiresAtMs']);
 check(d.version==='YNX-WALLET-DEVICE-RELEASE/v1'&&d.decision==='approved'&&d.purpose===DEVICE&&
   d.serviceDigest===pinned.release&&d.sdkDigest===c.inputs.stamp.digest&&
   Number.isSafeInteger(d.notBeforeMs)&&d.notBeforeMs>0&&Number.isSafeInteger(d.expiresAtMs)&&
   d.notBeforeMs<d.expiresAtMs&&d.expiresAtMs-d.notBeforeMs<=86400000,'DEVICE_SERVICE_POLICY');
}
export async function select(stage,source,root,digestPin){
 const c=await verifiedWalletReview(stage);
 const api=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
 const held=holdApprovals(c,api);
 let failure,report;
 try{
   const pin=protectedPin(api,source,digestPin);
   const d=held.read(pin,65536);
   checkReleaseDecision(c,d);
   const freshStart=Date.now(),start=performance.now();let floor=freshStart;
   function now(){
     held.assert();
     const t=Date.now(),dt=performance.now()-start;
     check(t>=floor&&dt>=0&&Number.isSafeInteger(d.notBeforeMs)&&d.notBeforeMs>0&&
       Number.isSafeInteger(d.expiresAtMs)&&d.notBeforeMs<d.expiresAtMs&&d.expiresAtMs-d.notBeforeMs<=86400000&&
       t>=d.notBeforeMs&&Math.max(t,Math.ceil(freshStart+dt))<d.expiresAtMs,'DEVICE_SERVICE_TIME');
     floor=t;return Math.max(t,Math.ceil(freshStart+dt));
   }
   now();base(root);
   const packet=held.read(d.packet,4194304);
   const inputs=new Map();
   const cached=(ref,max)=>{
     if(!inputs.has(ref))inputs.set(ref,held.read(ref,max));
     return inputs.get(ref);
   };
   const result=await deriveDeviceSelection(c,packet,d.inputs,cached,now());
   const {role,uid,entry,table}=result;
   const assert=async()=>{
     const check2=await deriveDeviceSelection(c,packet,d.inputs,cached,now());
     check(c.canonical(result)===c.canonical(check2),'DEVICE_SERVICE_RECHECK');
     now();
   };
   const path=rawFile(root,selector),raw=file(path);
   const candidate=Buffer.from(replaceEmpty(raw.toString('utf8'),table,entry,c));
   await assert();reread(raw,root);
   // Build a new, private graph next to the verified empty graph. Never
   // overwrite the source, previous deployment, decision or a previous run.
   const target=join(dirname(root),'device-'+role+'-'+digestPin);
   fs.mkdirSync(target,{mode:0o700});
   write(join(target,'host.mjs'),bytes(join(root,'host.mjs'),pinned.host));
   fs.cpSync(join(root,'release'),join(target,'release'),{recursive:true,force:false,errorOnExist:true,
     mode:fs.constants.COPYFILE_FICLONE,filter:src=>src!==path});
   write(rawFile(target,selector),candidate);
   const output=stamp(join(target,'release'));
   check(output.files===10435&&output.sha256!==pinned.release,'DEVICE_SERVICE_OUTPUT');
   // Independently recompute the expected graph, permitting only the single
   // fixed table change. Neither a new file nor a raced sibling can slip in.
   const rows=[];
   function visit(rel){
     const p=rawFile(root,rel),s=fs.lstatSync(p);
     if(s.isDirectory()){for(const child of fs.readdirSync(p).sort())visit(join(rel,child));}
     else{const b=rel===selector?candidate:file(p);rows.push([rel,b.length,sha(b)]);}
   }
   visit('');
   check(sha(JSON.stringify(rows))===output.sha256,'DEVICE_SERVICE_OUTPUT_CHANGED');
   base(root);
   await assert();
   const selection={version:1,action:'use-sealed-pair',approval:d.inputs.custody,role,
     serviceGid:uid,serviceUid:uid,releaseDigest:output.sha256};
   const config=c.canonical(selection);
   write(join(target,'selection.json'),config);
   await assert();
   report={stage:'device-release-for-independent-install',role,sourceSHA256:pin.sha256,
     selectorSHA256:sha(candidate),releaseSHA256:output.sha256,selectionSHA256:sha(config),
     ...(result.marker?{marker:result.marker}:{}),...data};
   write(join(target,'UNINSTALLED.json'),c.canonical(report));
 }catch(e){failure=e;}
 try{held.close();}catch(e){failure??=e;}
 if(failure)throw failure;
 return report;
}
if(import.meta.main){
 try{
   const [mode,...args]=process.argv.slice(2);
   check(process.getuid()>0&&process.getuid()===process.geteuid()&&process.platform==='darwin'&&process.arch==='arm64'&&
     process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&process.execArgv.includes('--no-addons')&&
     ((mode==='prepare'&&args.length===2)||(mode==='select'&&args.length===4)),'DEVICE_SERVICE_ARGUMENTS');
   const result=mode==='prepare'?prepareBase(...args):await select(...args);
   process.stdout.write(JSON.stringify(result)+'\n');
 }catch(error){
   const code=/^[A-Z][A-Z0-9_]+$/.test(error?.code)?error.code:'DEVICE_SERVICE_UNAVAILABLE';
   console.error(JSON.stringify({code,...data}));process.exitCode=1;
 }
}

