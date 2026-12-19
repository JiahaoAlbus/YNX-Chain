// Public strings and invalid inputs only. No administrative files, account,
// native provider, transport, role process, journal or signing operation.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {sha} from '../../../../../commissioning/stage.mjs';
import {canonical} from '../../isolated-operator/original.mjs';
import {original} from '../final.mjs';
import {historicalPoint,checkOperation,checkApproval,checkEnvelope,readFinalIssuer} from './read.mjs';

const bodyRaw='PUBLIC UNSIGNED BODY',pin=sha('PUBLIC NOT A DECISION');
const ids=original('enrollment',bodyRaw,pin),marker=ids.marker;
const action={role:'enrollment',body:{sha256:sha(bodyRaw)},enrollment:null,
  approval:{sha256:pin},journalPath:ids.journalPath};
const binding={networkId:'PUBLIC NETWORK',owner:'PUBLIC OWNER',keyVersion:'1',executionHeight:'12'};

test('historical time is bounded by all original windows and never by a clock supplied for signing',()=>{
  const d={notBeforeMs:1,expiresAtMs:50000},reg={notBeforeMs:2000,expiresAtMs:32000};
  const use={notBeforeMs:3000,expiresAtMs:18000},approval={issuedAtMs:8000,expiresAtMs:20000};
  const body={issuedAtMs:6000,expiresAtMs:22000},args=[d,reg,use,approval,body,90000];
  assert.equal(historicalPoint(...args),8000);
  for(let i=0;i<5;i++){
    const changed=args.slice();
    changed[i]={...args[i],expiresAtMs:8000};
    assert.throws(()=>historicalPoint(...changed),/SOURCE_SELECTION_WINDOW/);
  }
  assert.throws(()=>historicalPoint(d,{...reg,expiresAtMs:32001},use,approval,body,90000),/SOURCE_SELECTION_WINDOW/);
  assert.throws(()=>historicalPoint(d,reg,use,approval,body,7999),/FINAL_READ_TIME/);
  assert.throws(()=>historicalPoint(d,reg,use,approval,{},90000),/FINAL_READ_TIME/);
});

test('only the Final body, role and original approval identify the existing operation',()=>{
  assert.deepEqual(checkOperation('root',action,bodyRaw,marker),ids);
  for(const [role,row,raw,key] of [
    ['profile',action,bodyRaw,marker],['current',action,bodyRaw,marker],
    ['root',{...action,enrollment:{}},bodyRaw,marker],
    ['root',{...action,approval:{sha256:sha('replacement')}},bodyRaw,marker],
    ['root',{...action,journalPath:ids.journalPath+'/moved'},bodyRaw,marker],
    ['root',action,bodyRaw+' ',marker],['root',action,bodyRaw,sha('another operation')]
  ])assert.throws(()=>checkOperation(role,row,raw,key),/FINAL_READ_(ROLE|OPERATION)/);
  const profile=original('profile',bodyRaw,pin);
  const row={...action,role:'profile',journalPath:profile.journalPath};
  assert.throws(()=>checkOperation('profile',row,bodyRaw,profile.marker),/FINAL_READ_ROLE/);
  assert.deepEqual(checkOperation('profile',{...row,enrollment:{sha256:pin}},bodyRaw,profile.marker),profile);
});

test('missing or refused approval, wrong statement or role cannot pass the original decision check',()=>{
  const invalid={version:'YNX-ORIGINAL-SOURCE-ISSUANCE-APPROVAL/v1',role:'enrollment',
    purpose:'AUTH-SOURCE-ENROLLMENT',networkId:binding.networkId,owner:binding.owner,
    keyVersion:binding.keyVersion,bodySHA256:sha(bodyRaw),messageSHA256:sha('PUBLIC'),
    decision:'denied',issuedAtMs:1,expiresAtMs:2};
  for(const v of [{},invalid,{...invalid,decision:'approved',messageSHA256:sha('OTHER')},
    {...invalid,decision:'approved',role:'profile'},{...invalid,decision:'approved',bodySHA256:sha('OTHER')}])
    assert.throws(()=>checkApproval({canonical},v,'enrollment',binding,bodyRaw,'PUBLIC'),/FINAL_READ_APPROVAL/);
});

test('unknown result and changed historical envelope stop before the SDK signature step',()=>{
  const selection={role:'enrollment',marker,binding,bodyRaw};
  for(const data of [{state:'UNKNOWN'},{state:'RETAINED_DATA',marker},
    {state:'RETAINED_DATA',marker,original:'PUBLIC',originalSHA256:pin}])
    assert.throws(()=>checkEnvelope({canonical},selection,data),/FINAL_READ_ORIGINAL/);
  // Partial metadata has no member or signature and is never passed to a signer.
  const metadata={role:'enrollment',body:Buffer.from(bodyRaw).toString('base64url'),...binding};
  for(const change of [{role:'profile'},{body:'WA'},{executionHeight:'13'},{keyVersion:'2'},
    {networkId:'OTHER'},{owner:'OTHER'}]){
    const raw=canonical({...metadata,...change});
    const data={state:'RETAINED_DATA',marker,original:raw,originalSHA256:sha(raw)};
    assert.throws(()=>checkEnvelope({canonical},selection,data),/FINAL_READ_BINDING/);
    assert.throws(()=>checkEnvelope({canonical},selection,{...data,marker:pin}),/FINAL_READ_ORIGINAL/);
  }
});

test('bad inputs are rejected before inspecting any protected path or invoking the runtime',async()=>{
  for(const args of [['relative','/invalid',pin,marker],['/invalid','relative',pin,marker],
    ['/invalid','/invalid','0'.repeat(64),marker],['/invalid','/invalid',pin,marker.toUpperCase()]])
    await assert.rejects(readFinalIssuer(...args),/FINAL_READ_ARGUMENTS/);
});

test('the actual CLI preserves UNKNOWN and returns no original on an invalid marker',()=>{
  const run=spawnSync(process.execPath,['--no-addons','--no-global-search-paths','--disable-sigusr1',
    join(import.meta.dirname,'read.mjs'),'/invalid','/invalid',pin,'not-a-marker'],
    {encoding:'utf8',timeout:5000,cwd:import.meta.dirname});
  assert.equal(run.error,undefined);
  assert.equal(run.status,2);
  assert.equal(run.stdout,'');
  assert.deepEqual(JSON.parse(run.stderr),{state:'UNKNOWN',signatureVerified:false,
    authorized:false,current:false,maySign:false,admitted:false,deviceRegistered:false,
    transactionAuthorized:false,code:'FINAL_READ_ARGUMENTS'});
});
