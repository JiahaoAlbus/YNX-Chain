import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,generateKeyPairSync,X509Certificate} from 'node:crypto';
import {createServer} from 'node:tls';
import {once} from 'node:events';
import {encodeObservationProfile,isolatedLoopbackRead,readObservationEnvelopeDATA} from '../src/isolated-loopback-read.mjs';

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
