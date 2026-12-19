// No signed records, protected path, issuing identity, C++ compiler or device.
// Synthetic labels go to the digest-only comparison, never to build admission.
import test from 'node:test';
import assert from 'node:assert/strict';
import {compareManifest,openReviewedBuild,sha,read,sourcePins,corePin} from './inputs.mjs';

const h=label=>sha(Buffer.from(label));
const encode=p=>Buffer.from(JSON.stringify(p)+'\n');
function data(){
  const row={mode:1,reference:'public-reference',source:['current','1','2'],
    journal:['journal','1','3'],slot:['slot','1','4'],credentialReference:'keystore:public-label',
    registrationRevision:'1',itemID:h('item'),uiTimeoutMS:'20000',enrollmentDigest:h('enrollment'),
    spki:h('auth'),currentFrames:['frame.root','frame.profile','frame.current'],
    registeredDigests:['root','profile','current','subject'].map(h),originalRegistrationDigest:'',
    expectedNonce:'A'.repeat(43),previousHead:h('previous'),previousSequence:'2',previousFloor:'1',
    previousTimeFloor:'1',previousExecutionHeight:'2',
    transactionGateway:{host:'gateway.invalid',spki:h('gateway'),networkID:h('network'),nativeChainID:'6423'}};
  return {format:'YNX-ANDROID-REVIEWED-RELEASE/v1',variant:'release',applicationId:'com.ynxweb4.wallet',
    platform:'android',build:'60',signer:h('signer'),issuerAssetSHA256:h('asset'),deployment:h('deployment'),
    evidenceSHA256:h('review'),sourcePinsSHA256:sha(read(sourcePins,65536)),coreSHA256:corePin,
    from:'1',until:'2',uid:'10001',gid:'10001',minimumProtection:2,androidApprovalSpkiSHA256:h('approval'),
    rootDigest:h('root digest'),registryDigest:h('registry'),networkID:h('network'),rows:[row]};
}
function compare(p){const bytes=encode(p);return compareManifest(bytes,sha(bytes));}
const query=p=>({...structuredClone(p.rows[0]),mode:3,reference:'query-reference',source:['query','1','5'],
  transactionGateway:null,originalRegistrationDigest:h('historical')});

test('mode 3 can retain the journal but does not enable mode 1',()=>{
  const p=data();
  const first=compare(p);
  assert.equal(first.transactionRows,1);
  p.rows.push(query(p));
  const both=compare(p);
  assert.deepEqual([both.transactionRows,both.queryRows],[1,1]);
  assert.notEqual(first.headerSHA256,both.headerSHA256);
  assert.deepEqual(compare(p),both);
  p.rows[1].reference=p.rows[0].reference;
  assert.equal(compare(p).queryRows,1);
  p.rows.shift();
  const only=compare(p);
  assert.deepEqual([only.transactionRows,only.queryRows],[0,1]);
  assert(!JSON.stringify(only).includes('query-reference'));
  assert.throws(()=>openReviewedBuild(),/NO_INDEPENDENT_AUTH_ROOT_RELEASE/);
});
test('same data cannot be claimed after any row change, unknown key or extra input',()=>{
  const p=data();
  const body=encode(p);
  const first=compare(p);
  p.rows[0].previousExecutionHeight='3';
  assert.throws(()=>compareManifest(encode(p),sha(body)),/MANIFEST_PIN/);
  assert.notEqual(compare(p).headerSHA256,first.headerSHA256);
  const withCRLF=Buffer.from(JSON.stringify(p)+'\r\n');
  assert.throws(()=>compareManifest(withCRLF,sha(withCRLF)),/CANONICAL_RECORD/);
  p.rows[0].compilerFlags=[];
  assert.throws(()=>compare(p),/FIELDS/);
});
test('lab, alternate apps, historical signing, role alias and cross-network pins fail',()=>{
  for(const mutate of [
    p=>p.variant='deviceLab',p=>p.variant='custodyLab',p=>p.variant='debug',
    p=>p.applicationId+='.observer',p=>p.coreSHA256=h('other'),p=>p.sourcePinsSHA256=h('other'),
    p=>p.minimumProtection=1,p=>p.rows=[],p=>p.rows.push({...query(p),source:p.rows[0].source}),
    p=>p.rows.push({...query(p),slot:p.rows[0].source}),p=>p.rows.push({...p.rows[0],source:['second','1','7']}),
    (_,r)=>r.mode=2,(_,r)=>r.originalRegistrationDigest=h('historical'),(_,r)=>r.source[1]='01',
    (_,r)=>r.slot=r.source,(_,r)=>r.journal[0]='../journal',(_,r)=>r.itemID='0'.repeat(64),
    (_,r)=>r.previousFloor='3',(_,r)=>r.registeredDigests[0]=r.registeredDigests[3],
    (_,r)=>r.transactionGateway.spki=r.spki,(_,r)=>r.transactionGateway.host='wallet-auth.ynxweb4.com',
    (_,r)=>r.transactionGateway.host='10.0.2.2',(_,r)=>r.transactionGateway.networkID=h('other'),
    (_,r)=>r.transactionGateway.nativeChainID='1',(_,r)=>r.transactionGateway=null,
    (_,r)=>r.uid='0',(_,r)=>r.uiTimeoutMS='999',(_,r)=>r.reference='bad\n',
    (_,r)=>r.source[2]='18446744073709551616',(_,r)=>r.currentFrames[0]='bad\0frame'
  ]){
    const p=data();mutate(p,p.rows[0]);assert.throws(()=>compare(p),String(mutate));
  }
});

// Compare public input bytes only. No protected directory, signed approval,
// device, release authority or reviewedBuild override.
test('the prior enrollment and independent evidence comparison bind the reviewed upgrade together',async()=>{
  const {compareDeviceHandoff}=await import('./inputs.mjs');
  const {receiptDigest}=await import('../../../../../scripts/enrollment-release-1219/review.mjs');
  const p={...data(),build:'101'};
  const build='100',issuer=h('issuer'),reviewer=h('reviewer'),minimum=2;
  const first='YNX2-RELEASE 2 '+build+' '+p.signer+' '+issuer+' '+reviewer+' '+p.deployment+'\n';
  const pins=Buffer.from(first+
    'YNX2-ORIGINAL '+['op','account','request'].map(h).join(' ')+'\n'+
    'YNX2-EVIDENCE '+['review-op','apk','snapshot','reply','pem'].map(h).join(' ')+'\n'+
    'YNX2-AUTH-COMPARE '+p.androidApprovalSpkiSHA256+' 2\n');
  const record={format:'YNX-ANDROID-ENROLLMENT-COMPARISON/v1',
    package:p.applicationId,variant:'release',build,versionName:'1.0.100-testnet-preview-custody',
    signer:p.signer,apkSHA256:h('apk'),custodySHA256:h('image'),coreSHA256:corePin,
    enrollment:{mode:'v2',minimum,sha256:p.issuerAssetSHA256,spkiSha256:issuer},
    review:{build,signer:p.signer,minimum,issuer,reviewer,deployment:p.deployment,
      releaseSHA256:sha(Buffer.from(first)),issuerAssetSHA256:p.issuerAssetSHA256},
    auth:{variant:'release',build,scope:'uncommissioned',reviewedRows:0,deviceRegistration:false,
      authenticatedDispatch:false,releaseQualified:false,archiveSHA256:h('archive'),receiptSHA256:h('receipt')},
    linkID:'e'.repeat(24),link:{mapSHA256:h('map'),reproductionSHA256:h('tar'),commandSHA256:h('cmd')},
    loads:{unstrippedSHA256:h('before'),loadSHA256:h('load')}};
  const correlation=body=>sha(Buffer.concat([Buffer.from('YNX2-EVIDENCE-COMPARISON/v1\n'),body]));
  const independent={comparisonSHA256:correlation(pins),enrollmentReceiptSHA256:receiptDigest(record),
    acceptedEvidenceSHA256:p.evidenceSHA256};
  const receipt=encode(record);
  assert.equal(independent.enrollmentReceiptSHA256,sha(receipt));
  assert.equal(typeof compareDeviceHandoff,'function');
  const comparison=compareDeviceHandoff(p,independent,pins,receipt);
  assert.deepEqual(comparison,{issuer,minimum});
  assert.deepEqual(compareDeviceHandoff(p,independent,pins,receipt,h('request')),comparison);
  for(const wrong of [h('op'),h('account'),h('other request'),h('apk')]){
    assert.throws(()=>compareDeviceHandoff(p,independent,pins,receipt,wrong),/DEVICE_REQUEST/);
  }
  assert.throws(()=>compareDeviceHandoff(p,independent,pins,receipt,'0'.repeat(64)),/DIGEST/);
  for(const change of [{build:'100'},{build:'99'},{signer:h('new')},{issuerAssetSHA256:h('unexpected')},
    {androidApprovalSpkiSHA256:h('other')},{minimumProtection:3},{deployment:h('offline')},
    {evidenceSHA256:h('other approval')}]){
    const changed={...p,...change};
    assert.doesNotThrow(()=>compare(changed)); // syntax-only manifest is insufficient
    assert.throws(()=>compareDeviceHandoff(changed,independent,pins,receipt));
  }
  assert.throws(()=>compareDeviceHandoff(p,null,pins,receipt));
  for(const key of Object.keys(independent))
    assert.throws(()=>compareDeviceHandoff(p,{...independent,[key]:h('stale')},pins,receipt));
  assert.throws(()=>compareDeviceHandoff({...p,evidenceSHA256:correlation(pins)},
    {...independent,acceptedEvidenceSHA256:correlation(pins)},pins,receipt));
  for(const bad of [pins.toString().replace(h('apk'),h('other')),pins.toString().replace(' 2\n',' 3\n'),
      pins.toString().replace(reviewer,issuer),pins.toString()+'\n',pins.toString().replace(h('op'),'0'.repeat(64))]){
    const body=Buffer.from(bad);
    assert.throws(()=>compareDeviceHandoff(p,{...independent,comparisonSHA256:correlation(body)},body,receipt));
  }
  for(const change of [{variant:'deviceLab'},{package:p.applicationId+'.offline'},
    {enrollment:{...record.enrollment,mode:'legacy'}},{auth:{...record.auth,reviewedRows:1}},
    {apkSHA256:h('replacement')},{review:{...record.review,releaseSHA256:h('other')}}]){
    const changed=encode({...record,...change});
    assert.throws(()=>compareDeviceHandoff(p,{...independent,enrollmentReceiptSHA256:sha(changed)},pins,changed));
  }
  assert.throws(()=>openReviewedBuild(),/NO_INDEPENDENT_AUTH_ROOT_RELEASE/);
});
