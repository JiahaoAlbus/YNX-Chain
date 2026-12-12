// Offline build of the issuer's two *separate* storage modules. Neither is a
// client addon or a signing key. Do not distribute them in the Wallet app.
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {resolve,join,dirname,basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

const sha=data=>createHash('sha256').update(data).digest('hex');
const pins=JSON.parse(readFileSync(new URL('./issuer-storage-inputs.json',import.meta.url)));
function copyInputs(base,dest,inventory){
  mkdirSync(dest,{mode:0o700});
  for(const [name,hash] of Object.entries(inventory)){
    assert.equal(name,basename(name));
    const file=join(base,name);
    assert.equal(file,realpathSync(file));
    const data=readFileSync(file);
    assert.equal(sha(data),hash,name);
    writeFileSync(join(dest,name),data,{flag:'wx',mode:0o600});
  }
}
export function build(authPrefix,headers,destination){
  assert.deepEqual([process.platform,process.arch,process.versions.node,process.versions.openssl],
                   ['darwin','arm64','26.7.0','3.6.4']);
  const root=join(realpathSync(dirname(resolve(destination))),basename(resolve(destination)));
  mkdirSync(root,{mode:0o700});
  copyInputs(realpathSync(headers),join(root,'headers'),pins.headers);
  copyInputs(join(realpathSync(authPrefix),'native'),join(root,'src'),pins.native);
  const options={cwd:root,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},encoding:'utf8',timeout:90000};
  const outputs={};
  for(const role of ['current','root']){
    const name='original-source-'+role+'-dirfd';
    const target=name+'.node';
    execFileSync('/usr/bin/clang++',['-std=c++17','-dynamiclib','-undefined','dynamic_lookup',
      '-arch','arm64','-DNAPI_VERSION=8','-Iheaders','src/'+name+'-node.cpp','-o',target],options);
    const symbols=execFileSync('/usr/bin/nm',['-mu',target],options);
    assert(!symbols.split('\n').some(line=>line.includes('dynamically looked up')&&!line.includes(' _napi_')));
    execFileSync('/usr/bin/codesign',['--verify','--strict',target],options);
    outputs[target]=sha(readFileSync(join(root,target)));
  }
  const report={inputs:pins,outputs,admission:false,issuance:false};
  writeFileSync(join(root,'storage.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  return report;
}
if(import.meta.main){
  assert.equal(process.argv.length,5,'Expected committed SDK prefix, Node 26.7 headers directory and new private output directory');
  console.log(build(...process.argv.slice(2)).outputs);
}
