import {basename,dirname,join} from 'node:path';
import {check,digest,read,sha,sourcePins} from './inputs.mjs';

const names=['MobileCanonicalDATA','MobileHeldOriginals','MobileOriginalJournal',
  'MobileQualifiedOriginal','MobileRegisteredCapture','MobileRegisteredSlot',
  'MobileSourceMath','AndroidSelectedOriginal'].map(name=>name+'.o');

// llvm-ar rcsD, arm64 split cohort. Reject thin archives, unordered or
// additional objects and any discrepancy between archive members and receipt.
export function members(ar){
  check(ar.subarray(0,8).equals(Buffer.from('!<arch>\n')),'ARCHIVE_MAGIC');
  let pos=8;
  function take(expected){
    const head=ar.subarray(pos,pos+60);
    check(head.length===60&&head.toString('latin1',0,16).trimEnd()===expected&&
      head[58]===96&&head[59]===10,'ARCHIVE_MEMBER');
    const size=head.toString('latin1',48,58).trimEnd();
    check(/^[1-9][0-9]{0,9}$/.test(size),'ARCHIVE_LENGTH');
    pos+=60;
    const body=ar.subarray(pos,pos+Number(size));
    check(body.length===Number(size),'ARCHIVE_TRUNCATED');
    pos+=body.length;
    if(body.length%2)check(ar[pos++]===10,'ARCHIVE_PADDING');
    return body;
  }
  take('/');
  const table=take('//');
  let offset=0;
  const result={};
  for(const name of names){
    const entry=Buffer.from(name+'/\n');
    check(entry.equals(table.subarray(offset,offset+entry.length)),'ARCHIVE_NAME');
    const object=take('/'+offset);
    check(object.length>=64&&object.toString('hex',0,7)==='7f454c46020101'&&
      object.readUInt16LE(16)===1&&object.readUInt16LE(18)===183,'ARM64_OBJECT');
    result[name]=sha(object);
    offset+=entry.length;
  }
  check(offset===table.length&&pos===ar.length,'UNEXPECTED_CONTENT');
  return result;
}

export function inspectArchive(archive){
  check(basename(archive)==='libynx_auth_mobile.a','ARCHIVE_NAME');
  const receipt=read(join(dirname(archive),'archive.json'),32768);
  const ar=read(archive,32*1024*1024);
  const meta=JSON.parse(receipt.toString('utf8'));
  check(Buffer.from(JSON.stringify(meta,null,2)+'\n').equals(receipt),'RECEIPT_BYTES');
  check(meta.archive===basename(archive)&&meta.abi==='arm64-v8a'&&meta.api===24&&meta.ndk==='27.1.12297006'&&
    meta.sha256===sha(ar)&&meta.sourcePinsSHA256===sha(read(sourcePins,65536)),'ARCHIVE_COHORT');
  check(meta.deviceRegistration===false&&meta.authenticatedDispatch===false&&meta.releaseQualified===false,'CLAIMED_AUTHORITY');
  check(JSON.stringify(members(ar))===JSON.stringify(meta.objects),'OBJECT_MISMATCH');
  return {meta,receiptSHA256:sha(receipt)};
}

// Independent byte comparison for the release operator. Not an allowlist.
export function compareArchive(archive,expected,receipt){
  const result=inspectArchive(archive);
  check(result.meta.sha256===digest(expected)&&result.receiptSHA256===digest(receipt),'ARCHIVE_PIN');
  return result;
}
