// Prepare only static code, registry grammar and key-free verifiers. No
// registration, signed subject, approval, service root or session is preloaded.
import {join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {check,file,sha} from '../../commissioning/stage.mjs';
import {service,normalized,slots} from '../installer-1219/graph.mjs';
import {immutable} from '../attach-current-1219/protection.mjs';
import {loadTransferCodecs} from '../transfer-current-1219/reader.mjs';
import {limits} from '../transfer-current-1219/data.mjs';
import {fixedReview} from '../transfer-install-1219/prepare.mjs';
import ops from '../transfer-install-1219/install.cjs';
import {pinnedPair} from './bound-checks.mjs';
import {retainCode} from './snapshot.mjs';

const here=import.meta.dirname,desktop=resolve(here,'../../../..');
const frozen=resolve(here,'../transfer-install-1219');
const base=resolve(here,'../../../../../../../build-dec19/current-attachment-01');
const gateway=join(base,'host-01/release'),review=join(base,'review-01');
const receiver=join(service,'reader');
const isolated=resolve(here,'../issuer-1219/.qa/assembled-02');
const guarded='packages/wallet-auth/scripts/runtime-image-commissioning/protected-inputs.mjs';
const digest='2e7e8c1f2312a9443de94444c536451a6d5ef42da8c30606eb03c8a2631e64af';
const modules=[
  'src/root-current-v3/root-read-current-owner-v3.mjs',
  'native/original-source-root-contract-v2.mjs',
  'src/product-session-registry.js','src/pq-wallet-policy.js',
  'native/original-auth-identity-source-v2-verifier.mjs',
  'src/product-session-device-registration-v4.js'
];

function sourceList(){
  const manifest=join(frozen,'operator.sha256'),table=file(manifest);
  check(sha(table)==='4a64e5ac282603c092580423e30bd62286aab9cbf485f7e2408d46266c135363','CURRENT_OPERATOR_GRAPH');
  const rows=table.toString().trimEnd().split('\n');
  check(rows.length===19,'CURRENT_OPERATOR_COUNT');
  const leaves=rows.map(row=>{
    const p=join(desktop,row.slice(66));
    check(sha(file(p))===row.slice(0,64),'CURRENT_OPERATOR_BYTES');
    return p;
  });
  return [manifest,...leaves,...Object.keys(ops.tools).map(n=>join(review,n)),
    ...['bound-checks.mjs','snapshot.mjs','warm.mjs','window.mjs','fresh.mjs'].map(n=>join(here,n))];
}
function checkBound(){
  const pair=file(join(review,'pair-release.mjs')),stage=file(join(here,'../../commissioning/stage.mjs'));
  check(sha(pair)===ops.tools['pair-release.mjs']&&sha(stage)===ops.tools['stage.mjs'],'CURRENT_REVIEW_MODULE');
  const original=file(join(frozen,'prepare.mjs')).toString();
  const text=file(join(here,'bound-checks.mjs')).toString();
  check(sha(text)==='b110a1c2216746822aeaa90512aa32180fad6293d78ed204ddb2519ca0d53ded','CURRENT_CHECKS_CHANGED');
  function exact(raw,a,b){
    const i=raw.indexOf(a),j=raw.indexOf(b,i+1);
    check(i>=0&&j>i&&text.includes(raw.slice(i,j)),'CURRENT_SOURCE_DRIFT');
  }
  exact(original,'function checkPlan(','async function verifyPair(');
  exact(pair.toString(),'const reviewed=','const fixed=');
  exact(pair.toString(),'function administrative(','export function checkRequest(');
  exact(pair.toString(),'function candidate(','export async function reviewPair(');
}
async function staticOnly(receiving,production){
  check(process.getuid()>0&&process.getuid()===process.geteuid()&&process.getgid()===process.getegid()&&
    process.execArgv.join(' ')==='--no-addons --no-global-search-paths --disable-sigusr1'&&
    process.umask()===0o077,'CURRENT_OPERATOR_MODE');
  const then=performance.now();
  const leaves=sourceList();
  if(production){
    check(receiving===receiver&&process.execPath===ops.node&&process.platform==='darwin'&&process.arch==='arm64'&&
      ops.cleanEnvironment(process.env,process.getuid()),'CURRENT_OPERATOR_INSTALLATION');
    immutable(service);
    for(const n of Object.keys(slots))leaves.push(join(service,n));
  }else{
    check(receiving===isolated,'CURRENT_OFFLINE_ONLY');
    leaves.push(process.execPath);
  }
  const graph=retainCode([receiving,gateway],leaves);
  try{
    if(production){
      const {map}=normalized(service,true,true);
      for(const [rel,[kind]] of map)if(kind!=='l')immutable(join(service,rel));
    }
    checkBound();
    const api=await fixedReview();
    const runtime=await loadTransferCodecs(receiving),sdk=join(gateway,'packages/wallet-auth');
    const pair=pinnedPair(api);
    const stamp=await pair.graph(runtime.c,sdk);
    check(stamp.count===10433&&stamp.digest===ops.gateway&&runtime.c.inputs.stamp.digest===ops.sdk&&
      sha(file(join(gateway,guarded)))===digest&&sha(file(join(receiving,guarded)))===digest,'CURRENT_WARM_GRAPH');
    // The loaded JS graph is closed below. The only code-tree contents the
    // live comparison reads again are its registry and the two source texts.
    // Recheck the actual hashes, not just their metadata, before and after.
    const inputs=[join(sdk,pair.service),join(sdk,pair.reader),join(runtime.c.sdk,'product-session-registry.json')];
    const expected=inputs.map(p=>sha(file(p)));
    check(expected[2]===runtime.c.inputs.registryFileDigest,'CURRENT_REGISTRY_DIGEST');
    function current(){
      graph.current();
      for(const [i,p] of inputs.entries())check(sha(file(p))===expected[i],'CURRENT_SELECTED_SOURCE_CHANGED');
      if(production)immutable(service);
    }
    const loaded=new Map();
    for(const name of modules)loaded.set(name,await runtime.c.load(name));
    const c=Object.freeze({...runtime.c,load(name){
      check(loaded.has(name),'CURRENT_MODULE_NOT_WARM');
      return loaded.get(name);
    }});
    const records=Object.freeze({...runtime,c});
    sourceList();
    const start=performance.now();
    current();
    const stats=Object.freeze({staticEntries:graph.count,preloadedModules:loaded.size,
      preflightMs:Math.ceil(performance.now()-then),revalidationMs:Math.ceil(performance.now()-start)});
    return Object.freeze({graph:Object.freeze({current,close:graph.close}),pair,sdk,records,stats});
  }catch(e){graph.close();throw e;}
}

// No path argument, flag or diagnostic loader can promote a rehearsal to an
// operating instance. The only return from rehearsal is timing and counts.
export async function rehearsal(){
  const result=await staticOnly(isolated,false);
  try{
    result.graph.current();
    return Object.freeze({...limits,...result.stats,phase:'isolated-preflight-only',installed:false});
  }finally{result.graph.close();}
}
const prepared=new WeakMap();
export async function prepareInstalled(){
  const warm=await staticOnly(receiver,true);
  const readyAt=Date.now();
  const token=Object.freeze({readyAt,stats:warm.stats});
  prepared.set(token,{warm,readyAt,clock:ops.guardTime(readyAt,Number.MAX_SAFE_INTEGER)});
  return token;
}
export function claim(token){
  const held=prepared.get(token);
  check(held,'CURRENT_WINDOW_NOT_HELD');
  prepared.delete(token);
  return held;
}
export function discard(token){
  const held=prepared.get(token);
  prepared.delete(token);
  held?.warm.graph.close();
}
