import {execFileSync} from 'node:child_process';
import {strict as assert} from 'node:assert';
import {readFileSync,mkdtempSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {sha,sourcePins} from '../../../modules/ynx-pq-custody/android/auth-component/reviewed-release-1219/inputs.mjs';
import {compareInstallation,prepareUnsigned,prepareReviewed} from './prepare.mjs';

const src=process.argv[2];
if(!src)throw Error('Supply reviewed qualified-original-successor/final-r1/source');
const dir=fileURLToPath(new URL('.',import.meta.url));
const module=join(dir,'../../../modules/ynx-pq-custody'),component=join(module,'android/auth-component');
const pins=JSON.parse(readFileSync(sourcePins)).inputs;
const work=mkdtempSync(join(tmpdir(),'public-mobile-source-'));
const run=(exe,args,input)=>execFileSync(exe,args,{cwd:work,input,timeout:30000});
try{
 for(const name of ['MobileCanonicalDATA.cpp','MobileCanonicalDATA.hpp']){
  assert.equal(sha(readFileSync(join(src,name))),pins['auth/qualified-original-successor/final-r1/source/'+name]);
 }
 const options=['-std=c++17','-Wall','-Wextra','-Werror','-I',component,'-I',join(module,'native'),'-I',join(module,'test')];
 run('clang++',[...options,'-D__ANDROID__','-fsyntax-only',join(dir,'DirectoryReceipt.cpp')]);
 run('clang++',[...options,'-fsanitize=address,undefined',join(dir,'directory.PUBLIC.cpp'),'-o','roles']);
 run('clang++',[...options,'-I',src,join(src,'MobileCanonicalDATA.cpp'),join(dir,'canonical.PUBLIC.cpp'),'-o','canonical']);
 const rootDir=mkdtempSync(join(work,'private-'));
 const stat=statSync(rootDir,{bigint:true});
 const [report,known,tail]=run(join(work,'roles'),[rootDir]).toString('ascii').split('\n');
 assert.equal(tail,'');
 const receipt=Buffer.from(report+'\n'),original='a'.repeat(64);
 const frame='YNX-ANDROID-REQUEST-LOCATION/v1\ncom.ynxweb4.wallet\n'+original+'\n';
 const pin=sha(frame+process.geteuid()+' '+process.getegid()+' '+stat.dev+' '+stat.ino+' '+stat.gid+'\n');
 const measured=Buffer.from(JSON.stringify(JSON.parse(report).measurement)+'\n');
 assert.equal(compareInstallation(receipt,sha(receipt),pin,measured),original);
 assert.equal(known,sha(frame+'10001 10003 42 18446744073709551615 10002\n'));
 assert.throws(()=>compareInstallation(receipt,sha('other'),pin,measured),/INSTALLATION_RECEIPT/);
 assert.throws(()=>compareInstallation(receipt,sha(receipt),sha(frame+'other'),measured),/INSTALLATION_BINDING/);
 assert.throws(()=>compareInstallation(receipt,sha(receipt),pin,Buffer.from('{}')),/INSTALLATION_BINDING/);
 console.log('PASS request binding, independent receipt, actual parent and unsigned inode vector '+known);
 console.log('PASS descriptor pairing, alias, swapped role, permissions, disappearance, symlink, replacement and borrower lifetime');
 const {uid,gid,source,journal,slot}=JSON.parse(measured);
 const owner=i=>'0x'+String(i).repeat(40),networkID=sha('PUBLIC-network'),now=200000;
 // Only an unsigned public body. No registration, key, approval, Member,
 // protected resource contents, issuer, signature or positive claimant.
 const root=Buffer.from(JSON.stringify({algorithmVersion:'YNX-BATCH/v0.1',networkId:networkID,
   purpose:'wallet-mobile-qualified-source-v1',rootId:'PUBLIC-NOT-ROOT',rootOwner:owner(1),version:2}));
 const plan={uid,gid,applicationId:'com.ynxweb4.wallet',platform:'android',variant:'release',networkID,
   rootDigest:sha(root),registryDigest:sha('PUBLIC-registry')};
 const row={source,journal,slot,mode:3,reference:'PUBLIC-REF',expectedNonce:'_'.repeat(43),previousTimeFloor:'0',
   previousExecutionHeight:'4',previousSequence:'4',previousFloor:'1',previousHead:'',originalRegistrationDigest:'',
   registeredDigests:['root','profile','current','subject'].map(sha),currentFrames:['PUBLIC-A','PUBLIC-B','PUBLIC-C'],
   enrollmentDigest:sha('NO-ENROLLMENT'),spki:sha('PUBLIC-SPKI')};
 for(const role of ['profile','current'])assert.throws(()=>prepareReviewed(role,Buffer.alloc(0),3,'PUBLIC',{}),
  /NO_INDEPENDENT_AUTH_ROOT_RELEASE/);
 console.log('PASS missing independent decision blocks both reviewed paths before accepting callers');
 const spec={plan,row,measurement:measured,measurementSHA256:sha(measured),sourceId:'PUBLIC-TEST',root,
   profileOwner:owner(2),currentOwner:owner(3),subjectOwner:owner(4),
   enrollmentWindow:{issuedAtMs:now-100,expiresAtMs:now+100000}};
 const make=(r,s=spec)=>prepareUnsigned(r,s,now);
 const out=make('enrollment');assert.equal(out.unsigned,true);assert.equal(out.frame,'PUBLIC-A');
 assert.deepEqual(run(join(work,'canonical'),[],out.bodyOriginal),out.bodyOriginal);
 const e=JSON.parse(out.bodyOriginal);assert.equal(e.currentStatePath,source[0]);
 assert.deepEqual(e.operations,['mobile.transaction','mobile.registered-restore','mobile.original-query']);
 console.log('PASS unsigned enrollment input through original MobileCanonicalDATA, exact three purposes');
 assert.throws(()=>make('enrollment',{...spec,row:{...row,slot:journal}}),/DIRECTORY_ALIAS/);
 assert.throws(()=>make('enrollment',{...spec,row:{...row,slot:['other',...slot.slice(1)]}}),/DIRECTORY_BINDING/);
 assert.throws(()=>make('enrollment',{...spec,measurementSHA256:sha('Other')}),/MEASUREMENT/);
 assert.throws(()=>make('enrollment',{...spec,plan:{...plan,variant:'deviceLab'}}),/APPLICATION/);
 assert.throws(()=>make('enrollment',{...spec,profileOwner:owner(1)}),/ROLE_COLLISION/);
 assert.throws(()=>make('enrollment',{...spec,root:Buffer.from('other')}),/ROOT_DIGEST/);
 assert.throws(()=>make('enrollment',{...spec,enrollmentWindow:{issuedAtMs:now-1,expiresAtMs:now}}),/EXPIRED/);
 console.log('PASS directory receipt and role mismatch, application, independent root and expiry refuse');
 const context={networkId:networkID,account:owner(4),platform:'android',applicationId:plan.applicationId,
   protectedResourceRef:'PUBLIC',nativeChainID:'6423',vaultRevision:'1',registrationDigest:row.registeredDigests[3],
   keyVersion:'1',executionHeight:'4',nonce:sha('PUBLIC-nonce'),spendingBudgetOriginalDigest:sha('PUBLIC-policy')};
 const originals=Object.fromEntries(['binding','message','policy','keyVersion','executionHeight','review','encryptedBackup']
   .map(k=>[k,{bytes:1,sha256:sha(context[k]??k)}]));
 const scope={version:'1',mode:3,reference:row.reference,originalOperationID:'PUBLIC-OP',context,originals,
   issuedAtMs:now-10,expiresAtMs:now+50000};
 spec.profileInput={instanceId:'PUBLIC',generation:1,minimumSequence:2,minimumFloor:1,scope,
   issuedAtMs:now-80,expiresAtMs:now+90000};
 spec.currentInput={sequence:4,floor:2,status:'active',nonce:row.expectedNonce,subjectKeyVersion:'1',
   executionHeight:'4',issuedAtMs:now-5,expiresAtMs:now+29995};
 assert.throws(()=>make('profile'),/PRIOR_DIGEST/);
 assert.throws(()=>make('current'),/PRIOR_DIGEST/);
 const reject=(changes,re)=>assert.throws(()=>make('current',{...spec,currentInput:{...spec.currentInput,...changes}}),re);
 reject({status:'revoked'},/NOT_CURRENT/);reject({nonce:'a'.repeat(43)},/NOT_CURRENT/);
 reject({expiresAtMs:now+29996},/EXPIRED/);reject({expiresAtMs:now},/EXPIRED/);
 reject({subjectKeyVersion:'2'},/REVISION/);reject({sequence:3},/ROLLBACK/);reject({floor:0},/ROLLBACK/);
 reject({executionHeight:'3'},/HEIGHT/);
 assert.throws(()=>make('current',{...spec,row:{...row,previousHead:sha('changed')}}),/HEAD/);
 assert.throws(()=>make('current',{...spec,row:{...row,previousTimeFloor:String(now+1)}}),/CLOCK/);
 scope.mode=1;assert.throws(()=>make('current'),/SELECTOR/);scope.mode=3;
 originals.review.bytes=2097153;assert.throws(()=>make('profile'),/ORIGINAL_LIMIT/);
 console.log('PASS no prior statement cannot proceed, clock/status/nonce/revision/rollback/head/height/mode/size controls');
}finally{rmSync(work,{recursive:true,force:true});}
