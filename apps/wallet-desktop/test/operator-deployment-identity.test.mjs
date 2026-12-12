import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {inspectFullOperatorDeploymentIdentity} from '../src/features/pq-transaction/operator-deployment-identity.mjs';
const expected={origin:'https://public.example.invalid',chainId:6423,reportedCommit:'123456789abc'+'1'.repeat(28),reportedRelease:'PUBLIC-fixture-full40-release',genesisHash:'2'.repeat(64),spkiSha256:'3'.repeat(64)};
const original=()=>({origin:expected.origin,spkiSha256:expected.spkiSha256,status:{chainId:6423,catchingUp:false,persistence:true,persistenceError:'',build:{commit:expected.reportedCommit,release:expected.reportedRelease}},genesis:{height:0,hash:expected.genesisHash}});
test('full40 fixture exact identity matches DATA only, without authenticating TLS, deployment receipt or broadcast authority',()=>{
 const result=inspectFullOperatorDeploymentIdentity(expected,original());assert.equal(result.identityMatches,true);for(const key of ['liveReadback','TLSAuthenticated','receiptAuthenticated','SourceQualified','broadcastAuthorized'])assert.equal(result[key],false);
});
test('same12 prefix but different40, truncated commit and wrong release are not accepted aliases',()=>{
 for(const commit of [expected.reportedCommit.slice(0,12)+'4'.repeat(28),expected.reportedCommit.slice(0,12),expected.reportedCommit.toUpperCase()]){const bad=original();bad.status.build.commit=commit;assert.throws(()=>inspectFullOperatorDeploymentIdentity(expected,bad),/OPERATOR_DEPLOYMENT_VERSION_OR_HEALTH_DIFFERS/);}
 const release=original();release.status.build.release+='-other';assert.throws(()=>inspectFullOperatorDeploymentIdentity(expected,release),/OPERATOR_DEPLOYMENT_VERSION_OR_HEALTH_DIFFERS/);
 assert.throws(()=>inspectFullOperatorDeploymentIdentity({...expected,reportedCommit:expected.reportedCommit.slice(0,12)},original()),/OPERATOR_DEPLOYMENT_BINDING_INVALID/);
});
test('wrong genesis, SPKI, origin, chain or health refuses without fallback',()=>{
 const changes=[['genesis',v=>v.genesis.hash='5'.repeat(64)],['genesis',v=>v.genesis.height=1],['spki',v=>v.spkiSha256='6'.repeat(64)],['origin',v=>v.origin='https://alternate.example.invalid'],['version',v=>v.status.chainId=1],['version',v=>v.status.catchingUp=true],['version',v=>v.status.persistence=false],['version',v=>v.status.persistenceError='fault']];
 for(const [,change]of changes){const bad=original();change(bad);assert.throws(()=>inspectFullOperatorDeploymentIdentity(expected,bad));}
 for(const origin of ['http://public.example.invalid','https://public.example.invalid/','https://user:pass@public.example.invalid','https://public.example.invalid?override=1'])assert.throws(()=>inspectFullOperatorDeploymentIdentity({...expected,origin},original()),/OPERATOR_DEPLOYMENT_BINDING_INVALID/);
});
test('no deployment receipt means current65 config is preserved and candidate/full40 validator remains unactivated',()=>{
 const query=fs.readFileSync(new URL('../src/original-policy-supplier/operator-query.mjs',import.meta.url),'utf8'),transport=fs.readFileSync(new URL('../src/features/pq-transaction/node-transport.mjs',import.meta.url),'utf8');
 assert(query.includes("reportedCommit:'65efa82e0615'"));assert(query.includes("reportedRelease:'ynx-network-surgical-65efa82e0615'"));
 assert(!query.includes('operator-deployment-identity.mjs'));assert(!transport.includes('operator-deployment-identity.mjs'));
 assert(transport.includes("from '../../original-policy-supplier/operator-query.mjs'"));
});

test('shared operator preflight requires the configured Genesis and checkpoint in order', async () => {
 const {NORMAL_OPERATOR, operatorStatusMatches, readOperatorAnchors} = await import('../src/original-policy-supplier/operator-query.mjs');
 const checkpoint = {height: 49, hash: '6'.repeat(64)};
 const next = {...expected, checkpoint};
 const calls = [];
 const read = async path => {
  calls.push(path);
  return path === '/blocks/0' ? original().genesis : checkpoint;
 };
 assert.equal(operatorStatusMatches(original().status, next), true);
 assert.equal(operatorStatusMatches(original().status), false);
 assert.equal(await readOperatorAnchors(read, next), true);
 assert.deepEqual(calls, ['/blocks/0', '/blocks/49']);
 assert.equal(await readOperatorAnchors(read, {...next, checkpoint: {...checkpoint, hash: '7'.repeat(64)}}), false);
 calls.length = 0;
 assert.equal(await readOperatorAnchors(read, {...next, genesisHash: NORMAL_OPERATOR.genesisHash}), false);
 assert.deepEqual(calls, ['/blocks/0']);
});
test('PUBLIC successor release DATA requires the exact source, reported prefix, release and checkpoint',async()=>{
 const {validateOperatorSuccessorDATA,NORMAL_OPERATOR}=await import('../src/original-policy-supplier/operator-query.mjs');
 const source='123456789abc'+'1'.repeat(28),data={sourceCommit:source,reportedCommit:source.slice(0,12),reportedRelease:'ynx-bft-gateway-'+source.slice(0,12),chainId:6423,genesisHash:NORMAL_OPERATOR.genesisHash,origin:NORMAL_OPERATOR.origin,spkiSha256:NORMAL_OPERATOR.spkiSha256,checkpoint:{height:49,hash:'6'.repeat(64)}};
 const result=validateOperatorSuccessorDATA(data);assert.equal(result.sourceCommit,source);assert.equal(result.reportedCommit,source.slice(0,12));assert.equal(result.SourceAdmission,false);assert.equal(result.checkpoint.hash,data.checkpoint.hash);
 for(const patch of [{sourceCommit:source.slice(0,12)},{sourceCommit:'4'.repeat(40)},{reportedCommit:'f'.repeat(12)},{reportedRelease:'ynx-bft-gateway-'+('f'.repeat(12))},{chainId:1},{genesisHash:'9'.repeat(64)},{origin:'https://alternate.invalid'},{spkiSha256:'8'.repeat(64)},{checkpoint:null},{checkpoint:{height:0,hash:'6'.repeat(64)}},{checkpoint:{height:49,hash:'short'}},{extra:'bad'}])assert.throws(()=>validateOperatorSuccessorDATA({...data,...patch}),/AUTH_POLICY_OPERATOR_CONFIG_INVALID/);
});
test('PUBLIC successor selected DATA compares exact reported 12 and release plus required original checkpoint',async()=>{
 const {validateOperatorSuccessorDATA,operatorStatusMatches,readOperatorAnchors,NORMAL_OPERATOR}=await import('../src/original-policy-supplier/operator-query.mjs');
 const sourceCommit='123456789abc'+'1'.repeat(28),data={sourceCommit,reportedCommit:sourceCommit.slice(0,12),reportedRelease:'ynx-bft-gateway-'+sourceCommit.slice(0,12),chainId:6423,genesisHash:NORMAL_OPERATOR.genesisHash,origin:NORMAL_OPERATOR.origin,spkiSha256:NORMAL_OPERATOR.spkiSha256,checkpoint:{height:49,hash:'6'.repeat(64)}};
 const {SourceAdmission,...operator}=validateOperatorSuccessorDATA(data),status={chainId:6423,catchingUp:false,persistence:true,persistenceError:'',build:{commit:data.reportedCommit,release:data.reportedRelease}};
 assert.equal(SourceAdmission,false);assert.equal(operatorStatusMatches(status,operator),true);
 for(const bad of [{...status,chainId:1},{...status,catchingUp:true},{...status,persistence:false},{...status,persistenceError:'error'},{...status,build:{...status.build,commit:sourceCommit}},{...status,build:{...status.build,commit:'123456789abd'}},{...status,build:{...status.build,release:data.reportedRelease+'x'}}])assert.equal(operatorStatusMatches(bad,operator),false);
 const get=async path=>path==='/blocks/0'?{height:0,hash:data.genesisHash}:{height:49,hash:data.checkpoint.hash};assert.equal(await readOperatorAnchors(get,operator),true);
 for(const wrong of [{height:48,hash:data.checkpoint.hash},{height:49,hash:'7'.repeat(64)}])assert.equal(await readOperatorAnchors(async path=>path==='/blocks/0'?{height:0,hash:data.genesisHash}:wrong,operator),false);
 assert.equal(NORMAL_OPERATOR.reportedCommit,'65efa82e0615');assert.equal(NORMAL_OPERATOR.checkpoint,null);
 // The 12-byte reported identifier cannot authenticate the remaining 28 source
 // characters. A reviewed release must independently verify the full commit.
 assert.equal(validateOperatorSuccessorDATA({...data,sourceCommit:sourceCommit.slice(0,12)+'2'.repeat(28)}).SourceAdmission,false);
});
