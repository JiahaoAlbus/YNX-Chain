// No server listen, no authority object, no module substitution. Run the
// original observer and launcher with their actual unselected configuration.
import {registerHooks} from 'node:module';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {inventory,check} from '../commissioning/stage.mjs';

check(process.execArgv.includes('--no-addons')&&process.argv.length===3,'OFFLINE_HOST_REQUIRED');
const sdk=join(realpathSync(process.argv[2]),'packages/wallet-auth');
const expected='a0d01ce93d3436210eb0152cb6ffc8709aa104985c35eafbe9ef9477f32c3943';
check(inventory(sdk).digest===expected,'HOST_SDK');
const load=name=>import(pathToFileURL(join(sdk,'scripts',name+'.mjs')));
let attempts=0;
const hooks=registerHooks({resolve(id,context,next){
  if(id.endsWith('original-auth-identity.node'))attempts++;
  return next(id,context);
}});
try{
  const observer=await load('original-wallet-runtime-observer-launcher');
  const unconfigured=await load('original-wallet-runtime-observer-native-selection');
  assert.equal(unconfigured.originalWalletRuntimeObserverSelection,null);
  const launcher=await load('original-wallet-private-service-launcher');
  const server=createServer();
  const runtime=observer.createOriginalWalletRuntimeObserverLifetime(null,server);
  const acquisition=launcher.beginOriginalWalletPrivateServiceAcquisition();
  try{
    assert.equal(runtime.afterListen(),null);
    assert.equal(runtime.status().configured,false);
    assert.throws(()=>launcher.openOriginalWalletPrivateServiceAfterListen(null,runtime,acquisition),
      {code:'ORIGINAL_RUNTIME_NOT_CONFIGURED'});
  } finally {
    try{await launcher.closeOriginalWalletPrivateServiceAcquisition(acquisition);}
    finally{await runtime.close();}
  }
  const state=launcher.originalWalletPrivateServiceAcquisitionStatus(acquisition);
  assert.equal(state.captured,false);
  assert.equal(state.cleanupComplete,true);
  assert.equal(state.retained,0);
  assert.equal(server.listening,false);
  assert.equal(attempts,0);
  assert.equal(inventory(sdk).digest,expected);
  console.log(JSON.stringify({denial:'ORIGINAL_RUNTIME_NOT_CONFIGURED',attempts,observer:runtime.status(),state}));
}finally{hooks.deregister();}
