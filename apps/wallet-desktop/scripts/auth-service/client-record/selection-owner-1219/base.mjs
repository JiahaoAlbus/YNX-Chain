// Offline only. The prefix contains the empty SDK selector. The tools copy
// deliberately lacks that leaf until an independent release has been held.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {sha,check,file,verifiedWalletReview,walletReviewDigest} from '../../commissioning/stage.mjs';
import {node,pinnedParent} from '../../native-registry/bootstrap/service-runtime/pins.mjs';
export const directory='scripts/runtime-image-commissioning';
export const table=join(directory,'release-selected-inputs.mjs');
export const loader='src/original-auth-runtime-image-source-v1.js';
export const helper='src/original-auth-runtime-image-files-v1.js';
export const tooling=['commission.mjs','emit-reviewed-source.mjs','original-sdk.mjs','protected-inputs.mjs','release-selected-inputs.mjs'];
export const flags=['--no-addons','--no-global-search-paths','--disable-sigusr1'];
export const denied={issued:false,installed:false,admitted:false,activated:false};
export const valid=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)&&!/^0+$/.test(s);
const empty='06cf8ac0d521359dd65038d0fb49544d569b927d889ef5a7daa7dd266a3856d6';
const filesRoot='packages/wallet-auth';
// The commit below supplies the build recipe, not a checked-in SDK9 tree.
// Compare the full result, including the two generated projections.
export const recipe=Object.freeze({
  sourceCommit:'260b300bf6837aea8fbf91eb66895b75768b875e',
  sourceTree:'aea401347492f3a224a40411e40c469a867d299a'
});
export const origin=Object.freeze({
  recipeKind:'SDK9-WALLET-REVIEW-RECIPE',
  ...recipe,baseCommit:'84d489866a37f7bb22a2d378ff001e4ac252d33d',
  baseTree:'37ff6b11bd3902acd72a0f3db225badd4d244d44',
  baseFiles:10425,resultFiles:10427,resultDigest:walletReviewDigest
});
export function host(){
  check(process.getuid()>0&&process.getuid()===process.geteuid()&&process.getgid()===process.getegid()&&
    process.platform==='darwin'&&process.arch==='arm64'&&process.execArgv.join('|')===flags.join('|')&&
    process.versions.node==='26.7.0'&&process.versions.openssl==='3.6.4'&&
    sha(file(process.execPath))===node&&Object.keys(process.env).every(k=>['HOME','PATH','__CF_USER_TEXT_ENCODING'].includes(k))&&
    process.env.HOME==='/var/empty'&&process.env.PATH==='/usr/bin:/bin','OWNER_RUNTIME');
}
export function save(path,data){
  const fd=fs.openSync(path,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
export function listing(root){
  const rows=[];
  function visit(rel){
    const p=join(root,rel),s=fs.lstatSync(p);
    if(s.isDirectory())for(const n of fs.readdirSync(p).sort())visit(join(rel,n));
    else{const b=file(p);rows.push([rel,b.length,sha(b)]);}
  }
  visit('');return rows;
}
export function normal(rows){
  check(rows.length===10427&&sha(JSON.stringify(rows))===walletReviewDigest,'OWNER_SOURCE');
  return rows.map(([path,bytes,sha256])=>({path,bytes,sha256}));
}
export function shell(root){
  check(resolve(root)===root,'OWNER_ABSOLUTE');
  const tools=join(root,'tools',filesRoot);
  return {root,tools,output:join(root,'output'),prefix:join(root,'PREFIX-REVIEW.json'),script:join(tools,directory,'commission.mjs')};
}
function invoke(entry){
  const r=spawnSync(process.execPath,[...flags,entry],{cwd:dirname(entry),env:{HOME:'/var/empty',PATH:'/usr/bin:/bin'},
    encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:35000,maxBuffer:1048576});
  check(!r.signal&&!r.error,'OWNER_TOOL_INTERRUPTED');
  return r;
}
export function requireEmpty(sdk){
  const r=invoke(join(sdk,directory,'commission.mjs'));
  check(r.status===65&&r.stdout===''&&r.stderr===JSON.stringify({
    code:'AUTH_RUNTIME_IMAGE_ADMISSION_NOT_SUPPLIED',partial:null})+'\n','OWNER_DEFAULT_DENIAL');
}
export function runOriginal(script){
  const r=invoke(script);
  if(r.status!==0){
    let err;try{err=JSON.parse(r.stderr);}catch{}
    check(false,!err?.partial&&/^[A-Z][A-Z0-9_]+$/.test(err?.code)?err.code:'OWNER_PARTIAL_OR_UNKNOWN');
  }
  check(r.stderr==='','OWNER_UNEXPECTED_OUTPUT');
  const result=JSON.parse(r.stdout);
  check(r.stdout===JSON.stringify(result)+'\n','OWNER_TOOL_REPLY');
  return result;
}
export async function original(stage){
  host();
  const c=await verifiedWalletReview(stage);
  const rows=listing(c.sdk),files=normal(rows);
  const api=await c.load(join(directory,'protected-inputs.mjs'));
  check(api.PUBLIC_ORIGINAL_UID===0&&files.every(v=>api.relativeLeaf(v.path))&&
    sha(file(join(c.sdk,table)))===empty,'OWNER_PUBLIC_RUNTIME');
  return {c,api,files,rows};
}
export async function prepare(stage,out){
  const layout=shell(out);
  check(resolve(stage)===stage&&!out.startsWith(stage+'/')&&out!==stage&&!fs.existsSync(out),'OWNER_FRESH');
  pinnedParent(dirname(out));
  const {c,files,rows}=await original(stage);
  requireEmpty(c.sdk);
  const {sourceCommit,sourceTree}=recipe;
  for(const k of [sourceCommit,sourceTree])check(/^[0-9a-f]{40}$/.test(k)&&
    !/^0+$/.test(k)&&k!=='84d489866a37f7bb22a2d378ff001e4ac252d33d'&&
    k!=='37ff6b11bd3902acd72a0f3db225badd4d244d44','OWNER_NO_OLD_ORIGIN');
  fs.mkdirSync(out,{mode:0o700});
  fs.mkdirSync(layout.output,{mode:0o700});
  fs.mkdirSync(dirname(layout.tools),{recursive:true,mode:0o700});
  fs.cpSync(c.sdk,layout.tools,{recursive:true,force:false,errorOnExist:true,
    mode:fs.constants.COPYFILE_FICLONE,filter:p=>p!==join(c.sdk,table)});
  check(sha(JSON.stringify(listing(layout.tools)))===sha(JSON.stringify(rows.filter(([p])=>p!==table))),
    'OWNER_COPY_DIFF');
  const prefix=c.canonical({schema:'ynx-complete-normal-sdk-prefix/v1',sourceCommit,sourceTree,prefix:c.sdk,files});
  save(layout.prefix,prefix);
  const result={stage:'OWNER_REVIEW_INPUT_ONLY',origin,sourceCommit,sourceTree,sdkDigest:walletReviewDigest,
    registryDigest:c.inputs.registryDigest,operatorUid:process.getuid(),outputParent:layout.output,
    outputParentIdentity:(await c.load(join(directory,'protected-inputs.mjs'))).identity(fs.lstatSync(layout.output)),
    sourceRoot:c.sdk,prefixInventorySHA256:sha(prefix),files:files.length,selectionWritten:false,...denied};
  save(join(out,'OWNER-INPUT.json'),c.canonical(result));
  return result;
}
