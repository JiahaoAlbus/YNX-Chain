// The sealed QA launcher supplies only this public observation profile.
// The TLS identity is the emulator's loopback alias; the TCP peer is always
// local. No device proof, transaction method, network URL or secret is accepted.
import {X509Certificate,createHash} from 'node:crypto';
import {connect,checkServerIdentity} from 'node:tls';

const alias='10.0.2.2';
const digest=b=>createHash('sha256').update(b).digest('hex');
const requireData=ok=>{if(!ok)throw Error('ISOLATED_OBSERVATION_PROFILE_INVALID');};
const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)&&!/^0+$/.test(s);
const decode=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const asBase64=buf=>buf.toString('base64');
const NETWORK='16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f';

function inspect(config,configSHA256,der,leafSHA256) {
  requireData(Buffer.isBuffer(config)&&config.length<=1024&&hash(configSHA256)&&digest(config)===configSHA256);
  const {port,nativeGenesisHash,cometGenesisSHA256,migrationStateHash}=JSON.parse(decode(config));
  requireData(Number.isInteger(port)&&port>=38012&&port<47992&&nativeGenesisHash===NETWORK&&
    hash(cometGenesisSHA256)&&hash(migrationStateHash));
  const pins={nativeGenesisHash,cometGenesisSHA256,migrationStateHash};
  requireData(config.equals(Buffer.from(JSON.stringify({port,...pins})+'\n')));
  requireData(Buffer.isBuffer(der)&&der.length<=4096&&hash(leafSHA256)&&digest(der)===leafSHA256);
  const leaf=new X509Certificate(der);
  requireData(der.equals(leaf.raw)&&!leaf.ca&&leaf.subjectAltName==='IP Address:'+alias&&
    leaf.checkIP(alias)===alias&&leaf.publicKey.asymmetricKeyType==='ec'&&
    leaf.publicKey.asymmetricKeyDetails?.namedCurve==='prime256v1'&&leaf.verify(leaf.publicKey)&&
    leaf.keyUsage?.length===1&&leaf.keyUsage[0]==='1.3.6.1.5.5.7.3.1');
  const start=Date.parse(leaf.validFrom),end=Date.parse(leaf.validTo);
  requireData(end>start&&end-start<=7*86400000);
  return {port,pins,leaf,current:()=>{const t=Date.now();return start<=t&&t<end;}};
}

export function encodeObservationProfile(config,configSHA256,der,leafSHA256){
  requireData(inspect(config,configSHA256,der,leafSHA256).current());
  return ['YLO1',configSHA256,asBase64(config),leafSHA256,asBase64(der)].join('.');
}

// Only the exact, complete and noncacheable gateway error below may prompt
// one new balance observation. It says nothing about presence or funds.
const rejectedAccountReads=new WeakSet();
export const isRejectedAccountRead=error=>rejectedAccountReads.has(error);
// This bridge serves only a single bounded HTTP/1.0 response per connection.
export function readObservationEnvelopeDATA(bytes){
  requireData(Buffer.isBuffer(bytes)&&bytes.length<=20480);
  const offset=bytes.indexOf('\r\n\r\n');
  requireData(offset>0&&offset<=4096);
  const head=bytes.subarray(0,offset),data=bytes.subarray(offset+4);
  requireData(head.every(x=>x===13||x===10||(x>=32&&x<127))&&data.length>0&&data.length<=16384);
  const [line,...headers]=head.toString('ascii').split('\r\n');
  const rejected=line==='HTTP/1.0 502 Bad Gateway';
  requireData(rejected||/^HTTP\/1\.[01] 200 OK$/.test(line));
  const fields=new Map();
  for(const row of headers){
    const match=/^([A-Za-z0-9-]+): ([\x20-\x7e]+)$/.exec(row);
    requireData(match&&!fields.has(match[1].toLowerCase()));
    fields.set(match[1].toLowerCase(),match[2]);
  }
  requireData(fields.get('content-length')===String(data.length)&&!fields.has('transfer-encoding')&&
    !fields.has('content-encoding')&&/^application\/json(?:; *charset=utf-8)?$/i.test(fields.get('content-type'))&&
    /^no-store$/i.test(fields.get('cache-control')));
  if(rejected){
    requireData(data.equals(Buffer.from('{"error":"committed account query rejected with ABCI code 1"}\n')));
    const failure=Error('ISOLATED_LEDGER_UNAVAILABLE');
    rejectedAccountReads.add(failure);
    throw failure;
  }
  return {status:200,text:decode(data)};
}

export function isolatedLoopbackRead(encoded) {
  requireData(typeof encoded==='string'&&encoded.length<=7400&&/^YLO1\.[A-Za-z0-9+/=.]+$/.test(encoded));
  const [version,configPin,c,leafPin,d,...extra]=encoded.split('.');
  const config=Buffer.from(c,'base64'),der=Buffer.from(d,'base64');
  requireData(!extra.length&&version==='YLO1'&&asBase64(config)===c&&asBase64(der)===d);
  const {port,pins,leaf,current}=inspect(config,configPin,der,leafPin);
  const suffix='/committed-observation?'+new URLSearchParams(pins);
  function read(account,assertSelected,timeout=4000) {
    return new Promise((resolve,reject)=>{
      requireData(current()&&typeof account==='string'&&/^0x[0-9a-f]{40}$/.test(account));
      requireData(Number.isSafeInteger(timeout)&&timeout>=1&&timeout<=4000);
      const socket=connect({host:'127.0.0.1',port:port+1,ca:leaf.toString(),minVersion:'TLSv1.2',
        // The only trust anchor for this socket is the independently selected
        // self-signed END ENTITY, not a CA. BoringSSL needs explicit leaf
        // trust for a server restricted to digitalSignature. Check its exact
        // bytes twice, including before any account data can leave the app.
        allowPartialTrustChain:true,rejectUnauthorized:true,
        checkServerIdentity:(_,cert)=>cert.raw?.equals(der)?checkServerIdentity(alias,cert):
          Error('ISOLATED_OBSERVATION_PEER_MISMATCH')});
      let total=0,complete=false,verified=false;
      const parts=[];
      const stop=reason=>{
        if(complete)return;
        complete=true;clearTimeout(deadline);socket.destroy();
        reject(isRejectedAccountRead(reason)?reason:Error('ISOLATED_LEDGER_UNAVAILABLE'));
      };
      const deadline=setTimeout(stop,timeout);
      socket.once('error',stop).once('close',stop);
      socket.once('secureConnect',()=>{
        if(!current()||!socket.authorized||!socket.getPeerCertificate().raw?.equals(der))return stop();
        if(complete)return;
        try{assertSelected?.();}catch{return stop();}
        verified=true;
        socket.write('GET /accounts/'+account+suffix+' HTTP/1.0\r\nHost: '+alias+':'+(port+1)+
          '\r\nAccept: application/json\r\nConnection: close\r\n\r\n','ascii');
      });
      socket.on('data',part=>{
        total+=part.length;
        if(!verified||total>20480)return stop();
        parts.push(part);
      });
      socket.once('end',()=>{
        if(!verified||complete||!current())return stop();
        try{
          const value=readObservationEnvelopeDATA(Buffer.concat(parts));
          complete=true;clearTimeout(deadline);socket.destroy();resolve(value);
        }catch(error){stop(error);}
      });
    });
  }
  return Object.freeze({config:decode(config),read});
}
