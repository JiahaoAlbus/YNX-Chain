import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomInt} from 'node:crypto';
import {isolatedLedger} from '../src/isolated-ledger.mjs';
const account='0x'+'a'.repeat(40);
const pins={nativeGenesisHash:'1'.repeat(64),cometGenesisSHA256:'2'.repeat(64),migrationStateHash:'3'.repeat(64)};
test('no URL overrides or missing independent pins',()=>{
  for (const change of [{port:'38001'},{port:443},{url:'https://example.invalid'},{nativeGenesisHash:null},{migrationStateHash:'0'.repeat(64)}])
    assert.throws(()=>isolatedLedger(JSON.stringify({port:38001,...pins,...change})));
});
test('observe only an unlocked current account, no spend balance or rollback',async t=>{
  let calls=0, change=()=>{}, revision=1,locked=true;
  const row={owner:account, balance:'9007199254740993',nonce:'18446744073709551615',identity:{
    ...pins, version:'ynx-pq-wallet-identity-v1',source:'configured-abci-bootstrap',recordsView:'committed',hashAlgorithm:'sha256',nativeChainId:'6423',cometChainId:'ynx_6423-1',migrationHeight:'1',initialHeight:'2',currentStateHeight:'4',currentStateAppHash:'4'.repeat(64)}};
  const policy={source:'comet-rpc',recordsView:'committed',policyView:'next_execution',recordsComplete:true,
    owner:account,nativeChainId:'6423',networkId:pins.nativeGenesisHash,committedHeight:'4',
    committedAppHash:row.identity.currentStateAppHash,executionHeight:'5',ledgerNonce:'0',enabled:false,
    authorizationStatus:'legacy',pqSigningEnabled:false,committedAuthorizationStatus:'legacy',
    committedPQSigningEnabled:false,policy:null};
  let observedPolicy=policy;
  const server=createServer((req,res)=>{
    calls++;
    assert.equal(req.method,'GET');
    if(req.url==='/accounts/'+account+'/authorization'){
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(observedPolicy)+'\n');return;
    }
    assert.equal(req.url,'/accounts/'+account+'/committed-observation?'+new URLSearchParams(pins));
    change();
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(row));
  });
  for(let i=0;i<10;i++){
    try{await new Promise((resolve,reject)=>server.once('error',reject).listen(randomInt(38000,48000),'127.0.0.1',resolve));break;}
    catch(e){if(e.code!=='EADDRINUSE'||i===9)throw e;}
  }
  t.after(()=>server.close());
  const observe=isolatedLedger(JSON.stringify({port:server.address().port,...pins}));
  const read=()=>observe({status:()=>({account,revision,locked}),assertUnlocked(){if(locked)throw Error('locked');}},async()=>({account}));
  await assert.rejects(read(),/locked/);
  assert.equal(calls,0);
  locked=false;
  const result=await read();
  assert.equal(result.observation.balance,row.balance);
  assert.equal(result.observation.nonce,row.nonce);
  assert.equal(result.transferEnabled,false);
  assert.equal(result.formatted,undefined);
  row.nonce='0';
  const review=()=>observe({status:()=>({account,revision,locked}),assertUnlocked(){assert.equal(locked,false)}},async()=>({account}),{review:true});
  assert.equal((await review()).registration,'absent');
  for(const delta of [{committedHeight:'3',executionHeight:'4'},{owner:'0x'+'b'.repeat(40)},{committedAppHash:'5'.repeat(64)},{ledgerNonce:'1'},{pqSigningEnabled:true}]){
    observedPolicy={...policy,...delta};
    const r=await review();
    assert.equal(r.registration,'unknown');
    assert.equal(r.transferEnabled,false);
    assert.equal(r.observation.balance,row.balance);
  }
  change=()=>{revision+=2;};await assert.rejects(read());change=()=>{};
  row.identity.currentStateHeight='3';await assert.rejects(read());
  row.identity.currentStateHeight='4';row.identity.currentStateAppHash='8'.repeat(64);await assert.rejects(read());
  row.identity.currentStateHeight='5';row.balance=row.nonce=null;row.absent=true;
  assert.equal((await read()).observation.accountAbsent,true);
  row.identity.nativeGenesisHash='5'.repeat(64);await assert.rejects(read());
});
