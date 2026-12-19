// Public bytes only. An intake receipt by itself does not identify a Wallet
// review: the same application can have different public confirmation points.
import {check,sha} from '../../commissioning/stage.mjs';
import {applicationRef} from '../activation-1219/lookup.mjs';

export const version='YNX-WALLET-INTAKE-CURRENT-DATA/v1';
export const maxBytes=65536;
export const pin=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)&&!/^0+$/.test(x);
export const limits=Object.freeze({dataOnly:true,authorized:false,approved:false,currentObserved:false,
  registered:false,identityVerified:false,transactionAuthorized:false,retryAuthorized:false,maySign:false});

export function transferCodec(c,bridge,parseWalletApplication){
  function encode(received,packet,reference,expected){
    const {operationId,applicationReference,reviewReference,planSHA256}=expected;
    check([operationId,applicationReference,reviewReference,planSHA256].every(pin),'TRANSFER_REFERENCE');
    check(Buffer.isBuffer(packet)&&packet.length>0&&packet.length<=32768&&
      !(packet.buffer instanceof SharedArrayBuffer),'TRANSFER_PACKET');
    const bytes=Buffer.from(packet);
    // Use the original receiving graph's installed application and packet
    // codecs. Verify every term of the independently selected three-field ref.
    const intake=bridge.originalDATA(c,received,bytes,reference);
    const row=intake.row;
    check(row.operationId===operationId&&applicationRef(operationId,row.original).reference===applicationReference,
      'TRANSFER_APPLICATION_MISMATCH');
    check(sha(c.canonical(intake.reference))===reviewReference,'TRANSFER_REVIEW_MISMATCH');
    const original=Buffer.from(row.original).toString('base64url');
    const result=Buffer.from(c.canonical({version,planSHA256,applicationReference,reviewReference,
      reference:intake.reference,original,packet:bytes.toString('base64url')}));
    check(result.length<=maxBytes,'TRANSFER_SIZE');
    return result;
  }
  function decode(raw,expected){
    check(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=maxBytes&&
      !(raw.buffer instanceof SharedArrayBuffer),'TRANSFER_SIZE');
    const record=JSON.parse(raw.toString('utf8'));
    c.exact(record,['version','planSHA256','applicationReference','reviewReference','reference','original','packet']);
    check(record.version===version&&typeof record.original==='string'&&typeof record.packet==='string',
      'TRANSFER_ENCODING');
    const received=parseWalletApplication(Buffer.from(record.original,'base64url').toString('utf8'),
      'installed-application');
    const packet=Buffer.from(record.packet,'base64url');
    // This also checks exact UTF-8, base64url, both independent references
    // and the retained plan pin. Never take expected values from the file.
    check(raw.equals(encode(received,packet,record.reference,expected)),'TRANSFER_ORIGINAL_CHANGED');
    return packet;
  }
  return Object.freeze({encode,decode});
}

// The production reader and the offline candidate recheck share this file
// lifetime. The caller separately enforces which file class it can open.
export function holdPacketDATA(h,assertSelected,codec,expected){
  let closed=false,changed,closeFailure,packet;
  function current(){
    check(!closed,'TRANSFER_CLOSED');
    if(changed)throw changed.cause;
    try{assertSelected();h.current();}
    catch(cause){changed={cause};throw cause;}
  }
  function close(){
    if(!closed){
      closed=true;
      packet=undefined;
      try{h.close();}catch(cause){closeFailure={cause};}
    }
    if(closeFailure)throw closeFailure.cause;
  }
  try{
    current();
    packet=codec.decode(h.bytes,expected);
    current();
    return Object.freeze({current,close,packetDATA(){current();return Buffer.from(packet);}});
  }catch(cause){
    try{close();}catch(cleanup){throw new AggregateError([cause,cleanup],'TRANSFER_CLEANUP',{cause});}
    throw cause;
  }
}
