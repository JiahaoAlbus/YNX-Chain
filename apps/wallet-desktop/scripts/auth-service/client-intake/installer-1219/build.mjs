// No preinstall/postinstall, no activation plist, no user data or account creation.
import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {check,file,sha} from '../../commissioning/stage.mjs';
import {slots,flat,reader,normalized,absolute,mode,pin,candidate,tool,binaryGraph,dry} from './graph.mjs';
export const identifier='com.ynxweb4.wallet.qa.inert-intake.bbf7a3679eb30b94';
export const name='Wallet-Intake-Review-bbf7a3679eb30b94.pkg';
export function fresh(dest){
 const dir=absolute(dirname(dest)),s=fs.lstatSync(dir);
 check(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0&&process.getuid()===process.geteuid()&&
  process.umask()===0o077&&resolve(dest)===dest&&s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o7777)===0o700&&
  !fs.lstatSync(dest,{throwIfNoEntry:false})&&sha(file(process.execPath))===slots.node,'INTAKE_PRIVATE_OUT');
 fs.mkdirSync(dest,{mode:0o700});
}
export function save(path,info){
 fs.writeFileSync(path,JSON.stringify(info),{mode:0o600,flag:'wx',flush:true});
}
function copy(origin,target,perms){
 fs.copyFileSync(origin,target,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
 fs.chmodSync(target,perms);
}
export function build(stage,programs,licenses,out){
 fresh(out);
 const facts=reader(stage),base=join(out,'payload');
 fs.mkdirSync(base,{mode:0o700});fs.chmodSync(base,0o755);
 for(const [rel,kind,value] of facts.entries){
  const dest=join(base,'reader',rel);
  if(kind==='d'){fs.mkdirSync(dest,{mode:0o700});fs.chmodSync(dest,0o755);}
  else if(kind==='l'){fs.symlinkSync(value,dest);fs.lchmodSync(dest,0o755);}
  else copy(join(stage,rel),dest,0o444);
 }
 for(const n of Object.keys(slots)){
  const root=absolute(n.endsWith('-LICENSE')?licenses:programs);
  flat(root,n);
  copy(join(root,n),join(base,n),mode(n,'f'));
 }
 const graph=normalized(base);
 const controls={graph:graph.digest,entries:graph.map.size,sealedManifest:pin,
  previousUnreadable:facts.unreadable,previousUntraversable:facts.blocked,
  staticChecks:binaryGraph(base),reader:dry(base)};
 save(join(out,'INPUTS.json'),controls);
 const archive=join(out,name);
 tool('/usr/bin/pkgbuild',['--root',base,'--ownership','recommended','--install-location',candidate,
  '--identifier',identifier,'--version','1.0.0',archive],{cwd:out});
 const digest=sha(file(archive));
 const result={...controls,sha256:digest,bytes:fs.lstatSync(archive).size,candidate,
  installed:false,activated:false,signed:false,approved:false};
 save(join(out,'UNINSTALLED.json'),result);
 return result;
}
if(import.meta.main){
 check(process.argv.length===6,'INTAKE_BUILD_USAGE');
 console.log(JSON.stringify(build(...process.argv.slice(2))));
}
