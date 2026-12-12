import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';
import {inspectPQContractObservationDATA} from '../src/wallet-pq-contract-observation-data.mjs';

// Field values mirror the PUBLIC synthetic Gateway test at Chain 8af259bff;
// this does not create a trusted node, Source, account or signing permission.
const pins={target:'0x'+'12'.repeat(20),height:'12',gatewayCommit:'a'.repeat(40),cometNodeId:'1'.repeat(40),nativeGenesisHash:'2'.repeat(64),cometGenesisSHA256:'3'.repeat(64),migrationStateHash:'4'.repeat(64)};
const fixture=()=>({version:'ynx-pq-contract-execution-observation-v1',source:'configured-comet-rpc',gatewayBuild:{commit:pins.gatewayCommit,release:'local',buildTime:'unknown'},cometNodeId:pins.cometNodeId,identity:{version:'ynx-pq-wallet-identity-v1',source:'configured-abci-bootstrap',recordsView:'committed',hashAlgorithm:'sha256',nativeChainId:'6423',nativeGenesisHash:pins.nativeGenesisHash,cometChainId:'ynx_6423-1',cometGenesisSHA256:pins.cometGenesisSHA256,migrationStateHash:pins.migrationStateHash,migrationHeight:'8',initialHeight:'9',currentStateHeight:'12',currentStateAppHash:'5'.repeat(64)},executionState:{height:'12',appHash:'5'.repeat(64),nativeGenesisHash:pins.nativeGenesisHash,target:pins.target,name:'SampleEVMWriteCounter',sourceHash:'6'.repeat(64),deployedBytecodeHash:'7'.repeat(64),compilerConfigHash:'8'.repeat(64),expectedStorageCommitment:'9'.repeat(64)}});
const inspect=v=>inspectPQContractObservationDATA({status:200,text:JSON.stringify(v)},pins);

test('contract observation binds supplied coordinates but never grants authority',()=>{
 const result=inspect(fixture());assert.equal(result.height,'12');assert.equal(result.expectedStorageCommitment,'9'.repeat(64));
 for(const key of ['sourceAdmission','accountAuthorized','independentFinality','signingAuthorized'])assert.equal(result[key],false);
 const text=JSON.stringify(fixture(),null,2).replace('"target"','"tar\\u0067et"');assert.equal(inspectPQContractObservationDATA({status:200,text},pins).target,pins.target);
});
test('contract observation rejects errors, mismatches, ambiguous fields and bad coordinates',()=>{
 const edits=[v=>v.cometNodeId='e'.repeat(40),v=>v.gatewayBuild.commit='b'.repeat(40),v=>v.identity.nativeGenesisHash='a'.repeat(64),v=>v.identity.cometGenesisSHA256='a'.repeat(64),v=>v.identity.migrationStateHash='a'.repeat(64),v=>v.identity.currentStateHeight='13',v=>v.identity.initialHeight='8',v=>v.executionState.height='13',v=>v.executionState.appHash='a'.repeat(64),v=>v.executionState.target='0x'+'13'.repeat(20),v=>v.executionState.expectedStorageCommitment='0'.repeat(64),v=>v.executionState.sourceHash=null,v=>delete v.executionState.name];
 for(const edit of edits){const v=fixture();edit(v);assert.throws(()=>inspect(v),{code:'PQ_CONTRACT_OBSERVATION_INVALID'});}
 const duplicate=JSON.stringify(fixture()).replace('"height":"12"','"hei\\u0067ht":"12","height":"12"');
 assert.throws(()=>inspectPQContractObservationDATA({status:200,text:duplicate},pins),{code:'PQ_CONTRACT_OBSERVATION_INVALID'});
 for(const status of [400,502,503])assert.throws(()=>inspectPQContractObservationDATA({status,text:'{"error":"unavailable"}'},pins),{code:'PQ_CONTRACT_OBSERVATION_INVALID'});
 assert.throws(()=>inspectPQContractObservationDATA({status:200,text:JSON.stringify(fixture())},{...pins,height:'012'}),{code:'PQ_CONTRACT_OBSERVATION_INVALID'});
});

test('first controlled Gateway HTTP capture is not admitted as the pinned build',()=>{
 // First attempt ended with a cold-restart height mismatch; these are its
 // retained PUBLIC response bytes, not a successful four-node qualification.
 const file=name=>readFileSync(new URL(`./fixtures/chain-8af-contract-first-attempt/${name}`,import.meta.url));
 const digest=bytes=>createHash('sha256').update(bytes).digest('hex'),fixtureBytes=file('fixture-public.json');
 assert.equal(digest(fixtureBytes),'3c7cdcec763ed773cbd93baf42903292715d8a5665130768f010936321d2be7a');const fixture=JSON.parse(fixtureBytes);
 const expected={target:fixture.contract.target,height:'3',gatewayCommit:'8af259bff0f5227b41bb7577324cea2589dadc31',cometNodeId:fixture.operatorPins.nodeId,nativeGenesisHash:fixture.operatorPins.nativeGenesisHash,cometGenesisSHA256:fixture.operatorPins.cometGenesisSHA256,migrationStateHash:fixture.operatorPins.migrationStateHash};
 const rows=[['observed',200,'b5120a3eb78bf70608dc4bd4e0b5c44c4eb616dc1caa84bd044fbf6c6caf8318'],['stale-height',502,'4bddb065321bb028ec8ce4881bf0c2685057f54c8fb768ecfc67e5ce4dfb9342'],['missing-target',502,'2ac8eb9504e298bfa533bc2d117802c5d0cb24f01f4afa029db0a5a26adee3ab'],['unconfigured',503,'d8542ae9b948bb91940d71f0eb15143dca8f847009493ceefdfd151cb49b373d'],['caller-pin',400,'4dfe7bade24db19fc2dc89d23f29009f6330cc282afa3d978364b525709b4099']];
 for(const [name,want,sha] of rows){const raw=file(name+'.http');assert.equal(digest(raw),sha);const at=raw.indexOf('\r\n\r\n');assert.ok(at>0);const status=Number(raw.subarray(0,at).toString('ascii').split(' ')[1]),text=new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(at+4));assert.equal(status,want);if(name==='observed')assert.equal(JSON.parse(text).gatewayBuild.commit,'unknown');assert.throws(()=>inspectPQContractObservationDATA({status,text},expected),{code:'PQ_CONTRACT_OBSERVATION_INVALID'});}
});

test('four-node controlled Gateway HTTP is bound data before and after cold restart',()=>{
 // Local disposable validators, test keys and a controlled loopback proxy;
 // these public values are not an admitted source or an independent proof.
 const file=name=>readFileSync(new URL(`./fixtures/chain-8af-contract-four-node/${name}`,import.meta.url));
 const digest=bytes=>createHash('sha256').update(bytes).digest('hex'),fixtureBytes=file('fixture-public.json');
 assert.equal(digest(fixtureBytes),'302cb77e207648222e0b9b18e156985ed8245c9d7216fbc56ab877b5102fcf55');const fixture=JSON.parse(fixtureBytes);
 const expected={target:fixture.contract.target,height:'4',gatewayCommit:'8af259bff0f5227b41bb7577324cea2589dadc31',cometNodeId:fixture.operatorPins.nodeId,nativeGenesisHash:fixture.operatorPins.nativeGenesisHash,cometGenesisSHA256:fixture.operatorPins.cometGenesisSHA256,migrationStateHash:fixture.operatorPins.migrationStateHash};
 const rows=[['observed',200,'e69e6aa5d610e447f56f89f3cc724c105d829ad973b113e59457fafa3d636852'],['cold-observed',200,'12a0d1e2895aeb3041d2fd5a0e695c0c64959fc2a3189db2ebb3c70c874d6ba2'],['stale-height',502,'afe7916778154d23a07d6bfc33057f31cae4e78a5e1405b3b523ee597e601881'],['missing-target',502,'3c13fb5cc008aae8a9e6f97031c10985d96e13bafc8cb6733681ac14468abebc'],['unconfigured',503,'143c791f6f0d3c628b7ce4f78ad23abe27a08fa7d61bbb25b8b7bf8e55a4cd95'],['caller-pin',400,'a0eaef85859f43272db403d5e0d6f3bc960ae8351e72defbcf80a85319d2907e']];let first;
 for(const [name,want,sha] of rows){const raw=file(name+'.http');assert.equal(digest(raw),sha);const at=raw.indexOf('\r\n\r\n');assert.ok(at>0);const status=Number(raw.subarray(0,at).toString('ascii').split(' ')[1]),text=new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(at+4));assert.equal(status,want);if(status!==200){assert.throws(()=>inspectPQContractObservationDATA({status,text},expected),{code:'PQ_CONTRACT_OBSERVATION_INVALID'});continue;}const data=inspectPQContractObservationDATA({status,text},expected);assert.equal(data.expectedStorageCommitment,fixture.contract.expectedStorageCommitment);for(const key of ['sourceAdmission','accountAuthorized','independentFinality','signingAuthorized'])assert.equal(data[key],false);if(first)assert.equal(text,first);else first=text;}
});

test('environment-configured Gateway responses remain untrusted data across restart',()=>{
 // Actual loopback responses from disposable validators, not a trusted issuer.
 const file=name=>readFileSync(new URL(`./fixtures/chain-797-env-startup/${name}`,import.meta.url));
 const digest=bytes=>createHash('sha256').update(bytes).digest('hex'),fixtureBytes=file('fixture-public.json');
 assert.equal(digest(fixtureBytes),'7c5de2d25611ab8b4628904d62777cb0497b9c4f30365f15524fab640f7c5e9f');const fixture=JSON.parse(fixtureBytes);
 const expected={target:fixture.contract.target,height:'4',gatewayCommit:'797bde72c18d0d3157d6786f404b3634a090f0e0',cometNodeId:fixture.operatorPins.nodeId,nativeGenesisHash:fixture.operatorPins.nativeGenesisHash,cometGenesisSHA256:fixture.operatorPins.cometGenesisSHA256,migrationStateHash:fixture.operatorPins.migrationStateHash};
 const rows=[['observed',200,'12bac82361a083243ba08fe196287e94398f7060e8aeb8084a78f86a654fa64a'],['cold-observed',200,'fac8e42536307a714ebbf25b21b347e2fdce06552cdb905c75d5af14651440d9'],['unconfigured',503,'26038cb07c244c5790341d41ab1300f0ef4cc9d4ab1bb01640273483b14433cc'],['stale-height',502,'aeac5980dde9de5da78d7c2c754f4a39269a296d5a8606f7affaca334496087e'],['missing-target',502,'07e445062f52982d38e041a4c109f0c5610778df72026163e0c39f63bc236e13'],['caller-pin',400,'7cf91ece25b39a18c49536b3dce9339798ca5db6b749c9cfaf823a8c3cf2a72c']];let first;
 for(const [name,want,sha] of rows){const raw=file(name+'.http');assert.equal(digest(raw),sha);const at=raw.indexOf('\r\n\r\n');assert.ok(at>0);const status=Number(raw.subarray(0,at).toString('ascii').split(' ')[1]),text=new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(at+4));assert.equal(status,want);if(status!==200){assert.throws(()=>inspectPQContractObservationDATA({status,text},expected),{code:'PQ_CONTRACT_OBSERVATION_INVALID'});continue;}const data=inspectPQContractObservationDATA({status,text},expected);for(const key of Object.keys(fixture.contract))assert.equal(data[key],fixture.contract[key]);for(const key of ['sourceAdmission','accountAuthorized','independentFinality','signingAuthorized'])assert.equal(data[key],false);assert.throws(()=>inspectPQContractObservationDATA({status,text},{...expected,gatewayCommit:'a'.repeat(40)}),{code:'PQ_CONTRACT_OBSERVATION_INVALID'});if(first)assert.equal(text,first);else first=text;}
});
