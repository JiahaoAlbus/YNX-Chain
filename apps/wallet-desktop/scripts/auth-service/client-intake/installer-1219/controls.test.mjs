import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {checkBom} from './verify.mjs';
import {protectDirectory,privateDir,socketOwner,enforceIdentity} from './inspect.mjs';
import {mode,candidate,service,daemon} from './graph.mjs';

const manifest=new Map([['.',['d']],['node',['f',9]],['activate',['f',10]],['reader',['d']],
 ['reader/public.mjs',['f',77]],['reader/link',['l','../../packages/wallet-auth']]]);
const listing=['.\t40755\t0\t0\t','./node\t100555\t0\t0\t9','./activate\t100555\t0\t0\t10',
 './reader\t40755\t0\t0\t','./reader/public.mjs\t100444\t0\t0\t77',
 './reader/._public.mjs\t100444\t0\t0\t0','./reader/link\t120755\t0\t0\t26'].join('\n');
test('private packaging cannot become an installed listener, approval, record or launch item',()=>{
 assert(!candidate.startsWith(service));assert(!daemon.startsWith(candidate));
 assert.equal(checkBom(listing,manifest).size,7);
 for(const extra of ['records','receive.sock','.DS_Store','preinstall','approval.json','LaunchAgents/enable','../node','reader/../node']){
  assert.throws(()=>checkBom(listing+'\n./'+extra+'\t100555\t0\t0\t9',manifest));
 }
});
test('BOM must preserve program read, runtime execute, sole static owner and all components',()=>{
 for(const [before,after] of [['100444','100400'],['100555','100550'],['40755','40750'],['40755','40777'],
  ['0\t0\t77','0\t80\t77'],['0\t0\t77','501\t0\t77'],['\t77','\t78'],['120755','100755']])
  assert.throws(()=>checkBom(listing.replace(before,after),manifest));
 assert.throws(()=>checkBom(listing.split('\n').slice(0,-1).join('\n'),manifest));
 assert.throws(()=>checkBom(listing+'\n'+listing.split('\n')[1],manifest));
 assert.equal(mode('reader/obsolete.sh','f'),0o444);
 assert.equal(mode('reader/Node','f'),0o444);
});
test('missing, nonprivate, wrong owner and replacement directories do not authorize reopening',()=>{
 const account=process.getuid(),group=process.getgid();
 const original={dev:12n,ino:44n,birthtimeNs:99n,uid:BigInt(account),gid:BigInt(group),mode:0o40700n,isDirectory:()=>true};
 const d=privateDir(original,account,group),seal=createHash('sha256').update(JSON.stringify(d)).digest('hex');
 enforceIdentity(d,seal);
 for(const changed of [undefined,{...original,mode:0o40750n},{...original,uid:0n},{...original,gid:original.gid+1n},
    {...original,isDirectory:()=>false}])assert.throws(()=>privateDir(changed,account,group));
 for(const k of ['ino','dev','birthtimeNs']){
  const changed=privateDir({...original,[k]:original[k]+1n},account,group);
  assert.throws(()=>enforceIdentity(changed,seal),{code:'INTAKE_RECHECK_ORIGINAL_ONLY'});
 }
 if(account!==0)assert.throws(()=>protectDirectory(import.meta.dirname));
});
test('an endpoint with the wrong mode, link count, peer UID or submission GID is refused',()=>{
 const user=process.getuid(),group=process.getgid();
 const s={isSocket:()=>true,mode:0o140660n,uid:BigInt(user),gid:BigInt(group),nlink:1n};
 const ids={user:{id:user},clients:{id:group}};
 socketOwner(s,ids);
 for(const c of [{isSocket:()=>false},{mode:0o140666n},{mode:0o140600n},{uid:s.uid+1n},{gid:s.gid+1n},{nlink:2n}])
  assert.throws(()=>socketOwner({...s,...c},ids));
});
