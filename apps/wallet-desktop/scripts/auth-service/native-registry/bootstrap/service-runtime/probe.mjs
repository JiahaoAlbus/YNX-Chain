// Probe only the exact undeployed candidate. No SDK override, network target,
// caller authority or authority-bearing request is accepted by this entry.
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createServer} from 'node:net';
import {request} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {baseSDK,joint,node,bytes,stamp,pinnedParent,exact,h,device,final} from './pins.mjs';

const flags=['--no-addons','--no-global-search-paths','--disable-sigusr1'];
const base=import.meta.dirname,release=join(base,'release'),sdk=join(release,'packages/wallet-auth');
const load=p=>import(pathToFileURL(join(sdk,p)));
function verify(){
  pinnedParent(base);
  exact(process.platform==='darwin'&&process.arch==='arm64'&&process.versions.node==='26.7.0'&&
    process.versions.openssl==='3.6.4'&&process.versions.modules==='147'&&
    process.execPath===join(base,'node')&&process.argv.length===2&&process.cwd()===base&&
    JSON.stringify(process.execArgv)===JSON.stringify(flags),'PROCESS_BINDING');
  bytes(process.execPath,node);
  exact(process.report.getReport().sharedObjects.every(p=>p===process.execPath||
    p.startsWith('/System/Library/')||p.startsWith('/usr/lib/')),'NON_SYSTEM_DEP');
  exact(stamp(release).sha256===joint,'WRONG_RELEASE');
}
function rejected(f,code){
  try{f();}catch(cause){if(cause?.code===code)return code;throw cause;}
  throw Error('expected '+code);
}
async function bindings(){
  const src=await load('src/original-auth-identity-source-current.js');
  const sealed=await load('src/sealed-release.mjs');
  const root=await load('src/root-current-v3/root-read-current-owner-v3.mjs');
  const reg=JSON.parse(bytes(join(sdk,'product-session-registry.json'),
    '5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6'));
  const {productPlatformBinding}=await load('src/product-session-registry.js');
  const {checkRegistry}=await load('src/wallet-v4-route.mjs');
  const wallet=checkRegistry(reg),dev=productPlatformBinding(reg,'developer','macos');
  exact(wallet.productId==='wallet'&&wallet.clientId==='ynx-wallet-macos-v1'&&
    wallet.chainId==='ynx_6423-1'&&wallet.applicationId==='com.ynxweb4.wallet.macos'&&
    JSON.stringify(wallet.scopes)==='["account:read"]'&&wallet.clientId!==dev.clientId&&
    wallet.applicationId!==dev.applicationId,'WALLET_DEVELOPER_CONFUSION');
  const d=await load('native/original-product-device-v4-source-contract.mjs');
  const f=await load('native/original-product-device-v4-registered-finalization-source-contract.mjs');
  const operations={
    [d.PRODUCT_DEVICE_V4_SOURCE_PURPOSE]:d.PRODUCT_DEVICE_V4_SOURCE_OPERATIONS,
    [f.PRODUCT_DEVICE_V4_REGISTERED_FINALIZATION_PURPOSE]:f.PRODUCT_DEVICE_V4_REGISTERED_FINALIZATION_OPERATIONS
  };
  exact(JSON.stringify(operations[device])==='["device.current","device.http-proof"]'&&
    JSON.stringify(operations[final])==='["device.registered-finalize"]','PURPOSES');
  const roles={};
  for(const purpose of Object.keys(operations)){
    roles[purpose]={};
    for(const role of ['root','profile','current'])
      roles[purpose][role]=rejected(()=>src.requireSealedSourceSelection(role,purpose),'AUTH_SEALED_SELECTION_MISSING');
  }
  const custody=rejected(()=>sealed.assertRoleCurrent(),'ROLE_CUSTODY_NOT_BOUND');
  const plan=rejected(()=>root.assertReleaseSelectedRootReadCurrentPlanV3({}),'ROOT_V3_READ_RELEASE_NOT_CONFIGURED');
  exact(await src.loadOriginalAuthSourceCurrentService()===null&&
    await src.loadOriginalAuthSourceIssuanceService()===null,'UNEXPECTED_AUTH_REGISTRATION');
  const launch=await load('scripts/original-device-v4-server-current-launcher.mjs');
  const pair=await load('src/product-pair-session-v4-daemon.js');
  const ref=await launch.openOriginalDeviceV4ServerCurrentBeforeHost();
  try{
    const daemon=await pair.openOriginalProductPairSessionV4Daemon();
    try{
      pair.retainOriginalWalletV4Startup(daemon,ref,reg);
      const status=launch.originalDeviceV4ServerCurrentStartupStatus(ref);
      exact(!status.configured&&status.failurePresent&&status.failure?.code==='PAIR_V4_SOURCE_NOT_CONFIGURED'&&
        pair.originalProductPairSessionV4DaemonStatus(daemon).disabled===true,'UNEXPECTED_PAIR_STATUS');
      return {client:wallet.clientId,developer:dev.clientId,operations,roles,custody,plan,
        deviceCurrent:status.failure.code,pairDisabled:true,issuer:false,sourceCurrent:false};
    }finally{await pair.closeOriginalProductPairSessionV4Daemon(daemon);}
  }finally{await launch.closeOriginalDeviceV4ServerCurrentAfterHost(ref);}
}

function http(port,method,path){
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,method,path,agent:false,timeout:3000,
      headers:method==='POST'?{'content-type':'application/json','content-length':'2'}:{}},res=>{
      let raw='';
      res.on('error',reject);
      res.on('data',chunk=>{raw+=chunk;if(raw.length>4096)res.destroy(Error('LARGE_RESPONSE'));});
      res.on('end',()=>{
        try{
          const obj=JSON.parse(raw),code=obj.code??obj.error?.code??obj.error;
          exact(typeof code==='string'&&/^[A-Z_0-9]+$/.test(code),'UNKNOWN_RESPONSE_'+res.statusCode);
          if(path.startsWith('/v4/'))exact(res.statusCode===503&&res.headers['cache-control']==='no-store'&&
            code==='PAIR_V4_SOURCE_NOT_CONFIGURED'&&obj.authorized===false&&obj.newSession===false,'PAIR_RESPONSE');
          else if(path.includes('source-current'))exact(res.statusCode===503&&res.headers['cache-control']==='no-store'&&
            code==='AUTH_SOURCE_CURRENT_SERVICE_NOT_CONFIGURED','IDENTITY_RESPONSE');
          else exact(res.statusCode>=400&&res.statusCode<=599,'DEVELOPER_UNEXPECTED');
          resolve({method,path,status:res.statusCode,code,digest:h(raw)});
        }catch(e){reject(e);}
      });
    });
    req.on('timeout',()=>req.destroy(Error('HTTP_TIMEOUT')));req.on('error',reject);
    req.end(method==='POST'?'{}':undefined);
  });
}
async function serve(state){
  const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');
  const port=reserve.address().port;
  await new Promise(resolve=>reserve.close(resolve));
  const child=spawn(process.execPath,[...flags,join(sdk,'scripts/ynx-wallet-gatewayd.mjs')],{
    cwd:state,stdio:['ignore','pipe','pipe'],env:{HOME:state,TMPDIR:state,PATH:'/usr/bin:/bin',
      YNX_WALLET_GATEWAY_HTTP_ADDR:'127.0.0.1',YNX_WALLET_GATEWAY_HTTP_PORT:String(port),
      YNX_WALLET_GATEWAY_STATE_PATH:join(state,'gateway-state.json')}});
  let shutdown,privateService,exit,events=[];
  child.stderr.resume();
  const done=once(child,'close');
  const lines=createInterface({input:child.stdout});
  const ready=new Promise((resolve,reject)=>{
    lines.on('line',line=>{
      let ev;try{ev=JSON.parse(line);}catch{return;}
      events.push(ev.event);
      if(ev.event==='original_private_service_unavailable')privateService=ev.code;
      if(ev.event==='shutdown_incomplete')shutdown=ev;
      if(ev.event==='listening'&&ev.remoteDeployed===false&&ev.url==='http://127.0.0.1:'+port)resolve();
    });
    done.then(()=>reject(Error('LISTENING_FAILED')),reject);
  });
  const timer=setTimeout(()=>child.kill('SIGTERM'),15000);
  const responses=[];
  try{
    await ready;
    for(const [method,path] of [['GET','/v4/product-sessions/current'],['POST','/v4/product-sessions/revoke'],
      ['POST','/v4/product-pairs'],['POST','/v4/product-session-challenges'],['POST','/v4/product-sessions'],
      ['GET','/v1/auth-identity/source-current'],['GET','/v1/developer/original-http-principal']])
      responses.push(await http(port,method,path));
  }finally{
    clearTimeout(timer);
    if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
    exit=await done;
  }
  exact(exit[0]===1&&exit[1]===null&&privateService==='ORIGINAL_RUNTIME_NOT_CONFIGURED'&&
    !events.includes('shutdown')&&shutdown?.startupFailurePresent===true&&
    shutdown.observerCleanupFailurePresent===false&&shutdown.httpStopFailurePresent===false&&
    shutdown.privateTerminalUnknown===false,'CHANGED_SHUTDOWN_STATUS');
  return {responses,privateService,exit,shutdown,stateFiles:fs.readdirSync(state).sort()};
}
verify();
const actual=stamp(sdk);
exact(actual.files===10430&&actual.sha256===baseSDK,'WRONG_SDK');
const observed=await bindings();
const state=fs.mkdtempSync(join(base,'state-'));
const initial=await serve(state),restart=await serve(state);
exact(JSON.stringify(initial.responses)===JSON.stringify(restart.responses),'RESTART_RESPONSE_CHANGED');
verify();
console.log(JSON.stringify({node,joint,actual,observed,initial,restart,activated:false,authorized:false}));
