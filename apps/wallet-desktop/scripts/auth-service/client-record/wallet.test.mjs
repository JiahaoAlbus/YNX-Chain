import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {verifiedWalletReview} from '../commissioning/stage.mjs';
import {checkWalletScope} from './install.mjs';
const stage=process.env.YNX_WALLET_REVIEW_STAGE,app=process.env.YNX_TEST_ACCOUNT_QA;
const ctx=await verifiedWalletReview(stage);
const purpose='product-session-device-registered-finalization-source-v4';
const row={sourceId:'isolation',policy:{applicationId:'com.ynxweb4.wallet.macos',productId:'wallet',signatureContract:{purpose}}};
const data={sourceId:row.sourceId,purpose,platform:'macos',productId:'wallet',applicationId:row.policy.applicationId,registryDigest:ctx.inputs.registryDigest};
const root={networkId:'16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f',purpose};
function scope(fields={},base=root){
  const body=Buffer.from(JSON.stringify({...data,...fields})).toString('base64url');
  checkWalletScope(ctx,row,{rootRaw:JSON.stringify(base),enrollmentRaw:JSON.stringify({version:2,algorithmVersion:'YNX-BATCH/v0.1',body})});
}
test('unsigned scope comparison only, no authority',()=>{
  assert.equal(scope(),undefined);
  for(const key of Object.keys(data))assert.throws(()=>scope({[key]:'changed'}),{code:'CLIENT_WALLET_ENROLLMENT'});
  assert.throws(()=>scope({},{...root,networkId:'other'}),{code:'CLIENT_WALLET_NETWORK'});
  for(const p of [{applicationId:'com.ynxweb4.wallet.accountqa'},{productId:'developer'},{signatureContract:{purpose:'v5'}}]){
    assert.throws(()=>checkWalletScope(ctx,{...row,policy:{...row.policy,...p}}),{code:'CLIENT_WALLET_SCOPE'});
  }
});
test('real QA app cannot be selected as registered Wallet',()=>{
  assert.ok(app);
  const r=spawnSync(process.execPath,['--no-addons',fileURLToPath(new URL('./install.mjs',import.meta.url)),
    '--wallet-review',stage,app],{env:{PATH:'/usr/bin:/bin'},encoding:'utf8'});
  assert.equal(r.status,1);assert.equal(r.stdout,'');
  assert.deepEqual(JSON.parse(r.stderr),{code:'CLIENT_WALLET_APPLICATION',installed:false,admitted:false});
});
