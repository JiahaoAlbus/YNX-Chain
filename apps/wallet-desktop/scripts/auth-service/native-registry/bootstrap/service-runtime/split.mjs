// This builds two *unregistered* purpose-specific service trees. Nothing is
// installed into an existing release. There are no role rows or operator
// decisions here. A new reviewed graph is required after real commissioning.
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {h,exact,stamp,joint,pinnedParent,bytes,device,final} from './pins.mjs';
const here=import.meta.dirname;
const text=(p,sha)=>bytes(join(here,p),sha).toString();
const base='/Library/Application Support/YNX Wallet QA/';
const deviceBase=base+'DeviceCustody/',finalBase=base+'ServiceCustody/';
const live=text('../../../delta/current-device/live.mjs','6ec38692f41c3c1f98dc5096c6d20a0829e6032b8d4213e7377fd413284c7f8f');
const previous=text('../host.mjs','99607afdd199b522e62e449ea80a99970e8d40690a05295b1976500ffe62e729');
const gate=text('gate.mjs');
const write=(p,b)=>fs.writeFileSync(p,b,{mode:0o400,flag:'wx'});
export function one(s,from,to) {
  const parts=s.split(from);
  exact(parts.length===2,'AMBIGUOUS_INPUT_'+from.slice(0,12));
  return parts[0]+to+parts[1];
}
export function launch(role){
  exact(['device','final'].includes(role),'WRONG_ROLE');
  let host=previous;
  if(role==='device'){
    host=one(host,"base==='"+finalBase+"'+role","base===(role==='root'?'"+finalBase+"':'"+deviceBase+"')+role");
    host=one(host,final,device);
    host=one(host,'api.preflightCustody(',`check(role!=='root'||config.action==='use-sealed-pair');
  api.preflightCustody(`);
  }
  host=one(host,'  const key=await recoverWrappingHandle(first,pub=>ipc(first,pub));',
    `  if(!first&&role==='current'){
    const route=await load('src/current-route.mjs');
    await route.prepareCurrentRoute();
  }
  const key=await recoverWrappingHandle(first,pub=>ipc(first,pub));`);
  return one(host,'process.env.YNX_WALLET_GATEWAY_STATE_PATH=state;',
    `process.env.YNX_WALLET_GATEWAY_HTTP_ADDR='127.0.0.1';
      process.env.YNX_WALLET_GATEWAY_HTTP_PORT='${role==='device'?6440:6439}';
      process.env.YNX_WALLET_GATEWAY_STATE_PATH=state;`);
}
export async function brokers(){
  text('../broker.mjs','0e7a8991419038305bc3bcd07187225f1fb9d1400d9f22b99c64f7e66fe16f4c');
  const {render}=await import('../broker.mjs');
  const sources={};
  for(const [role,id] of [['profile','484'],['current','485']]){
    let c=render(role,id,id);
    c=one(c,finalBase,deviceBase);
    c=one(c,'YNX Wallet QA '+role+' sealed custody','YNX Wallet QA device '+role+' sealed custody');
    c=one(c,'com.ynxweb4.wallet.qa.pq-role.v1','com.ynxweb4.wallet.qa.pq-device-role.v1');
    c=one(c,'role-'+role+'-aes','device-'+role+'-aes');
    sources[role]=c;
  }
  return sources;
}

function adaptMaterial(raw){
  let s=one(raw,"const network=",`import {PRODUCT_DEVICE_V4_SOURCE_PURPOSE as device} from '../native/original-product-device-v4-source-contract.mjs';
const network=`);
  // The only root in this deployment is the pre-existing Final root. Its
  // original AAD is immutable, and generation is prohibited in this service.
  s=one(s,'plan.purpose===purpose','plan.purpose===(plan.role===\'root\'?purpose:device)');
  return one(s,"assertKey(handle,'encrypt');","ok(plan.role!=='root','DEVICE_ROOT_CREATION_FORBIDDEN');assertKey(handle,'encrypt');");
}

function adaptRelease(raw){
  let s=one(raw,'let selected,attempted=false;',`import {requireDeviceRootUse} from './original-auth-identity-source-current.js';
import {PRODUCT_DEVICE_V4_SOURCE_PURPOSE as device} from '../native/original-product-device-v4-source-contract.mjs';
let selected,attempted=false;`);
  // Approving a Final root operation NEVER releases that key to Device.
  s=one(s,"exact(d,['version','plan'",`const root=d.plan?.role==='root';
    exact(d,[...(root?['targetPurpose','enrollmentBodySHA256']:[]),'version','plan'`);
  s=one(s,'d.version===1&&d.action===action','d.version===(root?2:1)&&d.action===action');
  s=one(s,"const init=action==='seal-first-pair';",`const init=action==='seal-first-pair';
    if(root){
      ok(!init&&d.targetPurpose===device,'ROOT_DECISION_PURPOSE');
      requireDeviceRootUse(plan,d.enrollmentBodySHA256);
    }`);
  s=one(s,'return {plan,current,close:','return {plan,targetPurpose:root?d.targetPurpose:plan.purpose,current,close:');
  s=one(s,'role===plan.role&&purpose===plan.purpose','role===plan.role&&purpose===selected.holder.targetPurpose&&purpose===device');
  return s;
}
function selectPurpose(s,purpose) {
  const map=`
export function requireCurrentMap(purpose,profileDigest,spki,endpoint){
 requireSealedSourceSelection('current',purpose);
 const r=admittedSourceServices[0];
 if(purpose!=='${purpose}'||r.policy.applicationId!=='com.ynxweb4.wallet.macos'||
    r.policy.productId!=='wallet'||r.policy.spki!==spki||r.policy.endpoint!==endpoint||
    r.profiles?.length!==1||r.profiles[0].sha256!==profileDigest)fail('CURRENT_ROUTE_NOT_ADMITTED');
}
`;
  if(purpose===final)return s+map;
  return s+map+`
export function requireDeviceRootUse(plan,bodySHA256){
 requireSealedSourceSelection('root','${device}');
 const p=admittedSourceIssuance[0].plan;
 if(plan.role!=='root'||plan.purpose!=='${final}'||p.role!=='enrollment'||
    plan.owner!==p.binding.owner||plan.networkId!==p.binding.networkId||
    plan.keyVersion!==p.binding.keyVersion||p.policy.productId!=='wallet'||
    p.policy.applicationId!=='com.ynxweb4.wallet.macos'||sha(p.bodyRaw)!==bodySHA256)
    fail('DEVICE_ROOT_ENROLLMENT_NOT_APPROVED');
}
`;
}
function restrictHost(s){
  // Keep the product host's existing HTTP admission, observer, branded
  // request owner, disconnect and state identity fences before first write.
  s="import {beforeOriginal} from './current-route.mjs';\n"+s;
  s=one(s,'const dispatch=async(request,response)=>{',`const dispatch=async(request,response)=>{
      if(request.method!=='GET'||!request.url?.startsWith('/v1/auth-identity/source-current?')){
        response.writeHead(404,{'cache-control':'no-store'});response.end();return;
      }`);
  s=one(s,'const original=openOriginalAuthSourceCurrentRequest(this.#authSourceCurrent,request.method,request.url);',
    `const fence=beforeOriginal(request);
          const original=openOriginalAuthSourceCurrentRequest(this.#authSourceCurrent,request.method,request.url);`);
  return one(s,'this.#assertStateIdentity();original.writeOriginalResponse(request,response);',
    'this.#assertStateIdentity();fence();original.writeOriginalResponse(request,response);');
}
export function changes(src,role){
  const input=name=>bytes(join(src,'packages/wallet-auth/src',name)).toString();
  const dev=role==='device',purpose=dev?device:final;
  const roleGate=one(one(one(gate,'__ROLE__',role),'__PURPOSE__',purpose),'__BASE__',(dev?deviceBase:finalBase)+'current');
  return {
    'current-route.mjs':roleGate,
    'wallet-reviewed-live.mjs':live,
    'original-auth-identity-source-current.js':selectPurpose(input('original-auth-identity-source-current.js'),purpose),
    'product-session-gateway-node-host.js':restrictHost(input('product-session-gateway-node-host.js')),
    ...(dev?{'sealed-material.mjs':adaptMaterial(input('sealed-material.mjs')),
      'sealed-release.mjs':adaptRelease(input('sealed-release.mjs'))}:{})
  };
}
export async function split(src,out) {
  pinnedParent(dirname(out));
  exact(resolve(out)===out&&!out.startsWith(src+'/')&&stamp(src).sha256===joint,'ORIGINAL_REQUIRED');
  const deviceBrokers=await brokers();
  fs.mkdirSync(out,{mode:0o700});
  const report={joint,issued:false,admitted:false,activated:false};
  for(const role of ['final','device']){
    const tree=join(out,role),release=join(tree,'release'),sdk=join(release,'packages/wallet-auth');
    const patch=changes(src,role),overlay={};
    fs.mkdirSync(tree,{mode:0o700});
    fs.cpSync(src,release,{recursive:true,errorOnExist:true,force:false,filter:p=>{
      if(dirname(p)!==join(src,'packages/wallet-auth/src'))return true;
      return !Object.hasOwn(patch,p.split('/').pop());
    }});
    for(const [name,body] of Object.entries(patch)){
      write(join(sdk,'src',name),body);
      overlay[name]=h(body);
    }
    const host=launch(role);
    write(join(tree,'host.mjs'),host);
    if(role==='device'){
      for(const [name,c] of Object.entries(deviceBrokers))write(join(tree,name+'.c'),c);
    }
    report[role]={purpose:role==='device'?device:final,overlay,launchSHA256:h(host),
      release:stamp(release),sdk:stamp(sdk),tree:stamp(tree)};
  }
  exact(stamp(src).sha256===joint,'INPUT_CHANGED');
  write(join(out,'UNREGISTERED.json'),JSON.stringify(report));
  return report;
}
if(import.meta.main){
  exact(process.argv.length===4&&process.getuid()>0,'ARGUMENTS');
  console.log(JSON.stringify(await split(...process.argv.slice(2))));
}
