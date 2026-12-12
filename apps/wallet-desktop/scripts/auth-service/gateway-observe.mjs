// Isolated normal Gateway launch. Executes only against the uncommissioned SDK
// revision. No signing entry, no token, no activation, no fallback handler.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {join,resolve} from 'node:path';
import {readFileSync,mkdtempSync} from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';

assert.equal(process.argv.length,3);
const stage=resolve(process.argv[2]);
const sdk=join(stage,'packages/wallet-auth');
const inputs=JSON.parse(readFileSync(join(stage,'sdk-stage.json')));
assert.equal(inputs.inventorySHA256,'f4eee82073bda87123f8195391c896b5097ac734a8e2736a988f31c492fc3f03');
assert.equal(inputs.admitted,false);
assert.equal(inputs.scope,'committed-roles-review-only');
assert.deepEqual(inputs.changes,{
  "native/original-auth-source-v2-dispatch.mjs": "a41cf4ceb2622127c7f8d910cf3b17555b6a36b44983fe1b2f3dc5810063d159",
  "src/original-auth-source-current-v2.js": "05aac89973d1ee7126cc40948992740438a7689ec18b56d068d35dbc3999fa7a",
  "src/original-auth-source-issuance-v2.js": "2c33ca887c18e31681b9f5891f15d342029dab368c8471da4f40711ec7d46d97",
  "src/original-auth-source-role-set-v2.js": "ecd2765855b08acf63658007b73ac62aa09b857d71f84ab2adb080ffd3d0f234",
  "test/r185-source-current-async-integration.test.mjs": "0104ddb24187e5e276efcb5bf0906d7f32b7bd85fd5486dc7dc21ce21d0eb48e",
  "test/r185-source-current-v2-kernel.test.mjs": "ba6ebc530ed565210bec99a1542dbcab73235a9fe7da62416dc50f2f63185f9e",
  "test/source-current-committed-roles.test.mjs": "1feee93e36c6112b50fe61e7b5ce0a555cf80b951b23aa8aedfb58cbafa39e37"
});
for (const [name,digest] of Object.entries({
  ...inputs.changes,
  'scripts/ynx-wallet-gatewayd.mjs':'23b163ae4d9c825f84a2bff474e5f1cb5e15b2f42ab3ca5f9a5a9995dda7757e',
  'src/original-auth-identity-source-current.js':'d070a8efd603f7410e20dc6698b77039fab14070b5318accb063c4314171a724'
}))assert.equal(createHash('sha256').update(readFileSync(join(sdk,name))).digest('hex'),digest);
const cwd=mkdtempSync(join(stage,'gateway-qa-'));
const probe=createServer();
probe.listen(0,'127.0.0.1');
await once(probe,'listening');
const {port}=probe.address();
await new Promise(resolve=>probe.close(resolve));
const gateway=spawn(process.execPath,[join(sdk,'scripts/ynx-wallet-gatewayd.mjs')],{
 cwd,env:{PATH:'/usr/bin:/bin',HOME:cwd,TMPDIR:cwd,YNX_WALLET_GATEWAY_HTTP_ADDR:'127.0.0.1',YNX_WALLET_GATEWAY_HTTP_PORT:String(port),YNX_WALLET_GATEWAY_STATE_PATH:join(cwd,'isolated-state.json')},
 stdio:['ignore','pipe','inherit']
});
const closed=once(gateway,'close');
const ready=new Promise((resolve,reject)=>{
  const lines=createInterface({input:gateway.stdout});
  lines.on('line',line=>{
    try{
      const {event,code,configured,startupFailurePresent,observerCleanupFailurePresent,httpStopFailurePresent,privateTerminalUnknown}=JSON.parse(line);
      console.log(JSON.stringify({event,code,configured,startupFailurePresent,observerCleanupFailurePresent,httpStopFailurePresent,privateTerminalUnknown}));
      if(event==='listening')resolve();
    }catch{reject(Error('unexpected event'));}
  });
  lines.once('close',()=>reject(Error('local listener not ready')));
});
try{
  await Promise.race([ready,wait(10000,null,{ref:false}).then(()=>{throw Error('timeout');})]);
  const params=new URLSearchParams({profile:randomBytes(32).toString('hex'),nonce:randomBytes(32).toString('base64url')});
  const r=await fetch('http://127.0.0.1:'+port+'/v1/auth-identity/source-current?'+params,{redirect:'error',signal:AbortSignal.timeout(3000)});
  const body=await r.json();
  console.log(JSON.stringify({http:r.status,error:body.error,cache:r.headers.get('cache-control')}));
  assert.equal(r.status,503);assert.equal(body.error,'AUTH_SOURCE_CURRENT_SERVICE_NOT_CONFIGURED');
}finally{
  if(gateway.exitCode===null&&gateway.signalCode===null)gateway.kill('SIGTERM');
  const [code,signal]=await closed;
  console.log(JSON.stringify({code,signal}));
  process.exitCode=code??1;
}
