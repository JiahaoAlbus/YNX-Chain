import assert from 'node:assert/strict';
import {test} from 'node:test';
import {verifyFacts,bom} from './pack-runtime.mjs';

test('inert review layout excludes scripts, private data, writable and executable files',()=>{
  const keys=['NODE-LICENSE','OPENSSL-LICENSE','REVIEW.json','node.arm64'];
  const files=Object.fromEntries(keys.map((k,i)=>[k,{bytes:i+5}]));
  const sample=['.\t40755\t0\t0\t0',...keys.map((k,i)=>'./'+k+'\t100444\t0\t0\t'+(i+5))].join('\n');
  assert.equal(bom(sample,files),0);
  for(const bad of [
    sample.replace('100444','100555'),sample.replace('100444','100644'),
    sample.replace('100444\t0','100444\t501'),sample.replace('node.arm64','Scripts'),
    sample+'\n./node.arm64\t100444\t0\t0\t8',sample+'\n./._node.arm64\t100444\t0\t0\t0',
    sample+'\n./state\t100444\t0\t0\t1',sample.replace('LICENSE','LICENSE/../LICENSE'),
    sample.replace('40755','40777')
  ])assert.throws(()=>bom(bad,files,()=>Buffer.alloc(163)));
});
test('only exact probe observation without any authorization is eligible',()=>{
  const source={headers:'3.6.4',runtimeSelected:false,issuerApproved:false};
  const current={...source,executableSHA256:'a'.repeat(64),dependencies:[],
    signerIdentityVerified:false,readyForService:false,observation:{version:'26.7.0',
    openssl:'3.6.4',abi:'147',arch:'arm64',platform:'darwin',headers:0x3060004f,external:0,sql:1}};
  verifyFacts(source,current);
  for(const change of [
    x=>x.observation.external=1,x=>x.observation.headers=0x3060003f,x=>x.observation.abi=146,
    x=>x.observation.openssl='3.5.7',x=>x.observation.sql=0,x=>x.readyForService=true,
    x=>x.issuerApproved=true,x=>x.runtimeSelected=true,x=>x.issuer='test'
  ]){
    const candidate=structuredClone(current);change(candidate);
    assert.throws(()=>verifyFacts(source,candidate));
  }
});
