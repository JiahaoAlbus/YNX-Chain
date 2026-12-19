import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {request} from 'node:http';
import {createInterface} from 'node:readline';
import {h,stamp,pinnedParent,bytes,device,final,node} from './pins.mjs';
import {one} from './split.mjs';
const parent=process.env.YNX_SERVICE_RUNTIME_TEST;
pinnedParent(parent);
pinnedParent(dirname(parent));
assert.ok(process.execArgv.includes('--no-addons'));
bytes(process.execPath,node);
const flags=['--no-addons','--no-global-search-paths','--disable-sigusr1'];
const trees={
  final:'5eda3e9d190db58bba22fa33b9eeb34fdc3bddff61e8f48571f91cb130953ee7',
  device:'951846398e8eab002f1fe40c93b07f620824a3b56c1852a8e27b3f554dbe82e7'
};
test('exact changes keep both absent and ambiguous preimages closed',()=>{
  assert.throws(()=>one('', 'host','b'),/AMBIGUOUS_INPUT/);
  assert.throws(()=>one('hosthost', 'host','b'),/AMBIGUOUS_INPUT/);
});
function http(port,path){
  return new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,method:'GET',path,agent:false,timeout:3000},
      res=>{
        let raw='';
        res.on('error',reject);
        res.on('data',chunk=>{raw+=chunk;if(raw.length>512)res.destroy(Error('LARGE_RESPONSE'));});
        res.on('end',()=>resolve([res.statusCode,res.headers['cache-control'],raw]));
      });
    req.on('timeout',()=>req.destroy(Error('TIMEOUT')));req.on('error',reject);req.end();
  });
}
async function loopback(sdk,state){
  const reserve=createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');
  const port=reserve.address().port;
  await new Promise(resolve=>reserve.close(resolve));
  const child=spawn(process.execPath,[...flags,join(sdk,'scripts/ynx-wallet-gatewayd.mjs')],{
    cwd:state,stdio:['ignore','pipe','pipe'],env:{HOME:state,TMPDIR:state,PATH:'/usr/bin:/bin',
      YNX_WALLET_GATEWAY_HTTP_ADDR:'127.0.0.1',YNX_WALLET_GATEWAY_HTTP_PORT:String(port),
      YNX_WALLET_GATEWAY_STATE_PATH:join(state,'gateway.json')}});
  let shutdown,privateService;
  child.stderr.resume();
  const exit=once(child,'close');
  const lines=createInterface({input:child.stdout});
  const ready=new Promise((resolve,reject)=>{
    lines.on('line',line=>{
      let ev;try{ev=JSON.parse(line);}catch{return;}
      if(ev.event==='original_private_service_unavailable')privateService=ev.code;
      if(ev.event==='shutdown_incomplete')shutdown=ev;
      if(ev.event==='listening'&&ev.remoteDeployed===false&&ev.url==='http://127.0.0.1:'+port)resolve();
    });
    exit.then(()=>reject(Error('LISTEN_FAILED')),reject);
  });
  const timer=setTimeout(()=>child.kill('SIGTERM'),15000);
  try{
    await ready;
    for(const path of ['/v4/product-sessions/current','/v1/developer/original-http-principal','/v4/product-sessions/revoke'])
      assert.deepEqual(await http(port,path),[404,'no-store','']);
    assert.deepEqual(await http(port,'/v1/auth-identity/source-current?'),[503,'no-store','{"error":"AUTH_SOURCE_CURRENT_SERVICE_NOT_CONFIGURED"}']);
  }finally{
    clearTimeout(timer);
    if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
    assert.deepEqual(await exit,[1,null]);
    assert.equal(privateService,'ORIGINAL_RUNTIME_NOT_CONFIGURED');
    assert.equal(shutdown?.startupFailurePresent,true);
    for(const k of ['observerCleanupFailurePresent','httpStopFailurePresent','privateTerminalUnknown'])
      assert.equal(shutdown[k],false);
  }
}

for(const [role,purpose] of Object.entries({final,device})){
  test(role+' independent current service cold boot, no permission or cross-service fallback',{timeout:45000},async t=>{
    const tree=join(parent,role),sdk=join(tree,'release/packages/wallet-auth');
    assert.equal(stamp(tree).sha256,trees[role]);
    const load=p=>import(pathToFileURL(join(sdk,'src',p)));
    await load('product-session-gateway-node-host.js');
    const gate=await load('current-route.mjs');
    const src=await load('original-auth-identity-source-current.js');
    const sealed=await load('sealed-release.mjs');
    const live=await load('wallet-reviewed-live.mjs');
    assert.equal(await src.loadOriginalAuthSourceCurrentService(),null);
    assert.equal(await src.loadOriginalAuthSourceIssuanceService(),null);
    assert.throws(()=>src.requireCurrentMap(purpose),{code:'AUTH_SEALED_SELECTION_MISSING'});
    assert.throws(()=>sealed.assertRoleCurrent(),{code:'ROLE_CUSTODY_NOT_BOUND'});
    if(role==='device'){
      assert.throws(()=>src.requireDeviceRootUse(),{code:'AUTH_SEALED_SELECTION_MISSING'});
      for(const k of ['profile','current']){
        const c=bytes(join(tree,k+'.c')).toString();
        assert.match(c,/com.ynxweb4.wallet.qa.pq-device-role.v1/);
        assert.ok(c.includes('DeviceCustody/'+k)&&!c.includes('ServiceCustody/'));
      }
      assert.equal(fs.existsSync(join(tree,'root.c')),false);
    }else assert.equal(src.requireDeviceRootUse,undefined);
    assert.throws(()=>gate.beforeOriginal({}),{code:'CURRENT_ROUTE_NOT_INITIALIZED'});
    await assert.rejects(gate.prepareCurrentRoute(),{code:'CURRENT_HOST_PATH'});
    await assert.rejects(gate.prepareCurrentRoute(),{code:'CURRENT_ROUTE_ALREADY_SELECTED'});
    // Only route syntax, no signed profiles, endpoint, assigned role or identity.
    const f=h('final-route-syntax'),d=h('device-route-syntax');
    const uri=p=>'/v1/auth-identity/source-current?profile='+p+'&nonce='+Buffer.alloc(32).toString('base64url');
    assert.equal(live.routeCurrentDATA(f,d,'GET',uri(f)),'final');
    assert.equal(live.routeCurrentDATA(f,d,'GET',uri(d)),'device');
    assert.throws(()=>live.routeCurrentDATA(f,d,'POST',uri(f)),{code:'DEVICE_ROUTE_INPUT'});
    assert.throws(()=>live.routeCurrentDATA(d,d,'GET',uri(d)),{code:'DEVICE_ROUTE_OVERLAP'});
    assert.throws(()=>live.routeCurrentDATA(f,d,'GET',uri(h('other'))),{code:'DEVICE_ROUTE_UNKNOWN'});
    const state=fs.mkdtempSync(join(dirname(parent),'runtime-'+role+'-'));
    await loopback(sdk,state);
    const before=fs.readdirSync(state).sort();
    assert.deepEqual(before,['gateway.json','gateway.json.product-session-v2']);
    await loopback(sdk,state);
    assert.deepEqual(fs.readdirSync(state).sort(),before);
    assert.equal(stamp(tree).sha256,trees[role]);
    t.diagnostic(JSON.stringify({role,issued:false,activated:false,current:503,v4:404,developer:404,cold:true,shutdownExit:1}));
  });
}
