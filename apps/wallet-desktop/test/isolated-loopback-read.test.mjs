import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,generateKeyPairSync,X509Certificate} from 'node:crypto';
import {createServer} from 'node:tls';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';

// The clean git archive has no development module links. During packaging
// resolve the *actual staged* ledger and verifier in the same Electron process.
function subject(name){
  const local=new URL('../src/'+name,import.meta.url);
  if(process.argv[2]!=='--packaged-observation')return local;
  assert.ok(process.versions.electron&&process.env.ELECTRON_RUN_AS_NODE==='1'&&!process.env.NODE_PATH);
  const staged=pathToFileURL(join(process.cwd(),'src',name));
  assert.ok(readFileSync(staged).equals(readFileSync(local)));
  return staged;
}
const {encodeObservationProfile,isolatedLoopbackRead,readObservationEnvelopeDATA}=
  await import(subject('isolated-loopback-read.mjs'));

const hash=b=>createHash('sha256').update(b).digest('hex');
const owner='0x'+'1'.repeat(40);
const pins={nativeGenesisHash:'16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f',
 cometGenesisSHA256:'2'.repeat(64),migrationStateHash:'3'.repeat(64)};
const response='HTTP/1.0 200 OK\r\nCache-Control: no-store\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}';

test('only a complete bounded no-store response reaches the account decoder',()=>{
  const read=text=>readObservationEnvelopeDATA(Buffer.from(text));
  assert.deepEqual(read(response),{status:200,text:'{}'});
  for(const bad of [response.replace('200 OK','502 Bad Gateway'),response.replace('no-store','public'),
    response.replace('application/json','text/html'),response.slice(0,-1),response+'x',
    response.replace('Length: 2','Length: 02'),response.replace('Cache-Control','Transfer-Encoding: chunked\r\nCache-Control')]){
    assert.throws(()=>read(bad),/OBSERVATION_PROFILE/);
  }
});

function publicTestCertificate(t){
  const dir=mkdtempSync(join(tmpdir(),'ynx-observation-cert-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  // New, disposable server identity used solely for this loopback test.
  const cfg=join(dir,'server.cnf'),cert=join(dir,'tls.pem'),key=join(dir,'leaf.key');
  writeFileSync(cfg,'[req]\nprompt=no\ndistinguished_name=subject\nx509_extensions=leaf\n[subject]\nCN=Provider Test\n[leaf]\nsubjectAltName=IP:10.0.2.2\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n');
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  writeFileSync(key,privateKey.export({format:'pem',type:'pkcs8'}),{flag:'wx',mode:0o600});
  execFileSync('openssl',['req','-new','-sha256','-x509','-days','1','-key',key,'-out',cert,'-config',cfg],{stdio:'ignore'});
  return {cert:readFileSync(cert),key:readFileSync(key),bytes:new X509Certificate(readFileSync(cert)).raw};
}
test('only the exact preselected TLS peer receives one account GET and no secrets',async t=>{
  const issued=publicTestCertificate(t),other=publicTestCertificate(t),seen=[];
  const server=createServer({cert:issued.cert,key:issued.key},socket=>{
    let buffer='';
    socket.on('error',()=>{});
    socket.on('data',part=>{
      buffer+=part.toString('ascii');
      if(buffer.endsWith('\r\n\r\n')){seen.push(buffer);socket.end(response);}
    });
  });
  t.after(()=>server.close());
  let port;
  for(let n=0;n<12;n++){
    try{
      port=39000+Math.floor(Math.random()*7000);
      server.listen(port+1,'127.0.0.1');await once(server,'listening');break;
    }catch(e){ if(e.code!=='EADDRINUSE'||n===11)throw e; }
  }
  const config=Buffer.from(JSON.stringify({port,...pins})+'\n');
  const bind=(c=config,d=issued.bytes)=>encodeObservationProfile(c,hash(c),d,hash(d));
  const original=bind(),reader=isolatedLoopbackRead(original);
  assert.equal(reader.config,config.toString());
  await assert.rejects(reader.read(owner+'?x=1'));
  await assert.rejects(isolatedLoopbackRead(bind(config,other.bytes)).read(owner));
  assert.equal(seen.length,0);
  assert.deepEqual(await reader.read(owner),{status:200,text:'{}'});
  assert.deepEqual(seen,['GET /accounts/'+owner+'/committed-observation?'+new URLSearchParams(pins)+
    ' HTTP/1.0\r\nHost: 10.0.2.2:'+(port+1)+'\r\nAccept: application/json\r\nConnection: close\r\n\r\n']);
  for(const bad of [original+'.x',original.replace(hash(config),'1'.repeat(64)),original.replace(hash(issued.bytes),'2'.repeat(64))])
    assert.throws(()=>isolatedLoopbackRead(bad));
  for(const bad of [config.toString().trim(),JSON.stringify({port,...pins,endpoint:'https://example.invalid'})+'\n',
      JSON.stringify({port,...pins,nativeGenesisHash:'1'.repeat(64)})+'\n'])
    assert.throws(()=>bind(Buffer.from(bad)));
  assert.equal(seen.length,1);
});


test('a single fresh check may recover a rejected balance read, never a review, stale account or second failure',async t=>{
  const {isolatedLedger}=await import(subject('isolated-ledger.mjs'));
  const issued=publicTestCertificate(t),seen=[];
  const payload={owner,balance:'9007199254740993',nonce:'11',identity:{
    ...pins,version:'ynx-pq-wallet-identity-v1',source:'configured-abci-bootstrap',
    recordsView:'committed',hashAlgorithm:'sha256',nativeChainId:'6423',cometChainId:'ynx_6423-1',
    migrationHeight:'1',initialHeight:'2',currentStateHeight:'4',currentStateAppHash:'4'.repeat(64)}};
  const envelope=(body,status='200 OK')=>'HTTP/1.0 '+status+'\r\nCache-Control: no-store\r\nContent-Type: application/json\r\nContent-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body;
  const failure=envelope('{"error":"committed account query rejected with ABCI code 1"}\n','502 Bad Gateway');
  const success=envelope(JSON.stringify(payload)+'\n');
  const answers=[];
  let mark=0,onFirst=null,revision=1,locked=false,authenticating=false;
  const server=createServer({cert:issued.cert,key:issued.key},socket=>{
    let input='';
    socket.on('error',()=>{});
    socket.on('data',part=>{
      input+=part.toString('ascii');
      if(!input.endsWith('\r\n\r\n'))return;
      seen.push(input);
      if(seen.length===mark+1)onFirst?.();
      socket.end(answers.shift()??'');
    });
  });
  t.after(()=>server.close());
  let port;
  for(let n=0;n<12;n++){
    try{
      port=39000+Math.floor(Math.random()*7000);
      server.listen(port+1,'127.0.0.1');await once(server,'listening');break;
    }catch(e){if(e.code!=='EADDRINUSE'||n===11)throw e;}
  }
  const config=Buffer.from(JSON.stringify({port,...pins})+'\n');
  const observe=isolatedLedger(encodeObservationProfile(config,hash(config),issued.bytes,hash(issued.bytes)));
  const access={status:()=>({account:owner,revision,locked,authenticating}),
    assertUnlocked:()=>{if(locked)throw Error('locked');}};
  let selected=owner;
  const status=async()=>({account:selected});
  const run=(queue,{during=null,review=false}={})=>{
    answers.splice(0,answers.length,...queue);mark=seen.length;onFirst=during;
    return observe(access,status,{review});
  };
  assert.throws(()=>readObservationEnvelopeDATA(Buffer.from(failure)));
  const ok=await run([failure,success]);
  assert.equal(ok.observation.balance,payload.balance);
  assert.equal(ok.observation.nonce,'11');
  assert.equal(ok.transferEnabled,false);
  assert.equal(ok.formatted,undefined);
  assert.equal(seen.length,2);
  assert.equal(seen[0],seen[1]);
  assert.equal(seen[0],'GET /accounts/'+owner+'/committed-observation?'+new URLSearchParams(pins)+
    ' HTTP/1.0\r\nHost: 10.0.2.2:'+(port+1)+'\r\nAccept: application/json\r\nConnection: close\r\n\r\n');
  await assert.rejects(run([failure,failure,success]));assert.equal(seen.length-mark,2);
  await assert.rejects(run([failure,success],{review:true}));assert.equal(seen.length-mark,1);
  for(const wrong of [failure.replace('502','403'),failure.replace('code 1','code 3'),
      failure.replace('no-store','public'),failure.slice(0,-1),success.replace(owner,'0x'+'2'.repeat(40)),
      success.replace(pins.migrationStateHash,'a'.repeat(64))]){
    await assert.rejects(run([wrong,success]));assert.equal(seen.length-mark,1);
  }
  for(const during of [()=>{revision+=2;},()=>{locked=true;},()=>{authenticating=true;},
     ()=>{selected='0x'+'2'.repeat(40);}]){
    await assert.rejects(run([failure,success],{during}));
    assert.equal(seen.length-mark,1);
    locked=authenticating=false;selected=owner;
  }
  await assert.rejects(run([failure,success.replace('"currentStateHeight":"4"','"currentStateHeight":"3"')]));
  assert.equal(seen.length-mark,2);
  assert.equal((await run([success])).observation.stateHeight,'4');
  assert.equal(seen.length-mark,1);
});
