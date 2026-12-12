// Reproducible owned test composition. Supplier trees remain read-only; this
// copies only scoped source and links unchanged CORE dependency directories.
import {mkdir,readdir,cp,symlink,copyFile,writeFile,readFile,realpath} from 'node:fs/promises';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
if(process.argv.length!==6)throw Error('CLOUD_WT P06_WT PREPARED_CORE_COMPOSITION FRESH_OUTPUT required');
const [cloud,pay,core]=await Promise.all(process.argv.slice(2,5).map(value=>realpath(value)));
const requestedOut=resolve(process.argv[5]);
const out=join(await realpath(resolve(requestedOut,'..')),relative(resolve(requestedOut,'..'),requestedOut));
const contains=(parent,child)=>{const rel=relative(parent,child);return rel===''||rel!=='..'&&!rel.startsWith('../')&&!isAbsolute(rel);};
if([cloud,pay,core].some(source=>contains(source,out)||contains(out,source)))throw Error('Fresh output must not overlap a supplier/source tree');
const payCommit='7afa0ee56a439f2771def57a9ce1a4663b90b360';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const codecHash=sha(await readFile(join(core,'internal/ynxauth/invoice_action.go')));
if(codecHash!=='bcd011e971ee69d844c989c70ca20fedad804f7bdf28595e35bb982f73af23f8')throw Error('Original CORE codec pin differs');
const gitTree=spawnSync('git',['-C',pay,'rev-parse',payCommit+'^{tree}'],{encoding:'utf8'});
if(gitTree.status!==0||!/^[0-9a-f]{40}\n$/.test(gitTree.stdout))throw Error('Fixed P06 tree unavailable');
await mkdir(out,{recursive:false,mode:0o700});
for(const name of ['go.mod','go.sum'])await copyFile(join(core,name),join(out,name));
await mkdir(join(out,'internal'));
for(const item of await readdir(join(core,'internal'),{withFileTypes:true})){
  if(['cloud','developerauthority','payproduct','paygateway'].includes(item.name))continue;
  await symlink(join(core,'internal',item.name),join(out,'internal',item.name));
}
await symlink(join(core,'third_party'),join(out,'third_party'));
for(const name of ['cloud','developerauthority'])await cp(join(cloud,'internal',name),join(out,'internal',name),{recursive:true});
await mkdir(join(out,'apps/cloud/cmd'),{recursive:true});
await cp(join(cloud,'apps/cloud/cmd/ynx-cloudd'),join(out,'apps/cloud/cmd/ynx-cloudd'),{recursive:true});
const archive=spawnSync('git',['-C',pay,'archive',payCommit,'internal/payproduct','internal/paygateway'],{maxBuffer:16*1024*1024});
if(archive.status!==0)throw Error('Fixed P06 source archive unavailable');
const unpack=spawnSync('tar',['-x','-C',out],{input:archive.stdout,maxBuffer:1024*1024});
if(unpack.status!==0)throw Error('Fixed P06 source extraction failed');
const shim=join(cloud,'apps/cloud/tests/native-pay-composition.integration.go.txt');
await copyFile(shim,join(out,'internal/payproduct/cloud_owner_composition_test.go'));
const sourcePins=[];
async function pin(name){
  const entries=await readdir(join(out,name),{withFileTypes:true});
  for(const item of entries.sort((a,b)=>a.name.localeCompare(b.name))){
    const path=join(name,item.name);
    if(item.isDirectory())await pin(path);
    else if(item.isFile()){const bytes=await readFile(join(out,path));sourcePins.push({path,bytes:bytes.length,sha256:sha(bytes)});}
    else throw Error('Copied source contains a non-regular entry');
  }
}
for(const name of ['internal/cloud','internal/developerauthority','internal/payproduct','internal/paygateway','apps/cloud/cmd/ynx-cloudd'])await pin(name);
for(const path of ['go.mod','go.sum']){const bytes=await readFile(join(out,path));sourcePins.push({path,bytes:bytes.length,sha256:sha(bytes)});}
await writeFile(join(out,'CLOUD_COMPOSITION.json'),JSON.stringify({cloudSource:cloud,payCommit,payTree:gitTree.stdout.trim(),unchangedCore:core,codecHash,toolchain:'go1.26.10',sourcePins,scope:'temporary integration only; unchanged CORE dependencies remain linked and require supplier provenance; no source admission, native approval or funds'},null,2));
process.stdout.write(out+'\n');
