// Offline file check only. No require/import of anything inside the app.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstatSync,realpathSync,readdirSync,readlinkSync,openSync,closeSync,fstatSync,constants,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {measureInstalledAuthImage} from './measure-installed-auth-image.mjs';
import assert from 'node:assert/strict';
const install='/Library/Application Support/YNX Wallet QA/Build7/YNX Wallet Account QA.app';
const digest='d72f2ffd1ed1623dfd5e10eab597441eaf06fe0f3bde609b7f111cc9a64dc5d8';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function stable(a,b){
  for(const field of ['dev','ino','size','mode','nlink','uid','gid','mtimeMs','ctimeMs'])
    assert.equal(a[field],b[field],'Image changed during measurement');
}
export function payloadDigest(root){
  const hash=createHash('sha256');
  let files=0;
  const protectedTree=root===install;
  function walk(rel){
    const path=join(root,rel),s=lstatSync(path);
    if(protectedTree){
      assert.equal(s.uid,0,'Installation is not owned by the system');
      if(!s.isSymbolicLink())assert.equal(s.mode&0o022,0,'Writable installation');
    }
    if(s.isDirectory()){
      hash.update(JSON.stringify([rel,'d',s.mode]));
      for(const name of readdirSync(path).sort())walk(join(rel,name));
    }else if(s.isSymbolicLink()){
      const link=readlinkSync(path);
      assert(!link.startsWith('/')&&realpathSync(path).startsWith(root+'/'),'External symlink');
      hash.update(JSON.stringify([rel,'l',link]));
    }else{
      assert(s.isFile()&&s.nlink===1&&s.size<=512*1024*1024,'Unexpected installation entry');
      const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
      try{
        stable(s,fstatSync(fd));
        hash.update(JSON.stringify([rel,'f',s.mode,sha(readFileSync(fd))]));
        stable(s,fstatSync(fd));files++;
      }finally{closeSync(fd)}
    }
    stable(s,lstatSync(path));
  }
  assert.equal(realpathSync(root),root);
  walk('');
  return {files,digest:hash.digest('hex')};
}
export function verifyInstallation(){
  assert(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()!==0,'Run as a normal macOS arm64 user');
  for(let parent=dirname(install);;parent=dirname(parent)){
    const row=lstatSync(parent);
    assert(row.isDirectory()&&row.uid===0&&!(row.mode&0o022),'Unprotected installation parent');
    if(parent==='/')break;
  }
  const receipt=execFileSync('/usr/sbin/pkgutil',['--pkg-info','com.ynxweb4.wallet.accountqa.internal.build7'],{encoding:'utf8'});
  assert.match(receipt,/^version: 0\.6\.10\.7$/m);
  const tree=payloadDigest(install);
  assert.equal(tree.digest,digest,'Installed files do not match the frozen Build 7 payload');
  const image=measureInstalledAuthImage(install);
  assert(image.selectionFields&&image.sdk.files===822&&image.component.files===9);
  assert.deepEqual(payloadDigest(install),tree);
  return {install,tree,image,kind:'offline-measurement-only',runtimeAdmitted:false,deviceEnrolled:false,approvalAvailable:false};
}
if(import.meta.main){
  try{console.log(JSON.stringify(verifyInstallation(),null,2))}
  catch(e){console.error(JSON.stringify({verified:false,code:e.code??'VERIFICATION_FAILED'}));process.exitCode=1}
}
