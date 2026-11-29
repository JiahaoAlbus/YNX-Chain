// Produces a marked test-only browser build in a new isolated directory.
// It deliberately substitutes authentication; never install or deploy it.
import {cp,mkdir,readdir,readFile,symlink} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const [sourceArg,destinationArg,esbuildArg]=process.argv.slice(2);
if(!sourceArg||!destinationArg||!esbuildArg||process.argv.length!==5)throw Error('usage: node prepare-controlled.mjs SOURCE NEW_DESTINATION ESBUILD_PACKAGE');
const source=resolve(sourceArg),destination=resolve(destinationArg),esbuild=resolve(esbuildArg);
const manifest=JSON.parse(await readFile(join(esbuild,'package.json'),'utf8'));
if(manifest.name!=='esbuild'||manifest.version!=='0.25.12')throw Error('expected locked esbuild 0.25.12');
const changed=execFileSync('git',['-C',source,'status','--porcelain'],{encoding:'utf8'});
if(changed.trim())throw Error('controlled build inputs are not a clean fixed source');
await mkdir(destination); // refuse an existing directory; never clean or overwrite it
for(const name of ['merchant-console/src','merchant-console/scripts','seller-console/scripts','seller-console/vendor']){
 const target=join(destination,'apps',name);await mkdir(dirname(target),{recursive:true});await cp(join(source,'apps',name),target,{recursive:true});
}
for(const name of await readdir(join(source,'apps/seller-console'))){if(name.endsWith('.js')||name==='product-session-registry.json')await cp(join(source,'apps/seller-console',name),join(destination,'apps/seller-console',name));}
const deps=join(destination,'apps/merchant-console/node_modules');await mkdir(deps);
for(const entry of await readdir(join(source,'apps/merchant-console/node_modules'))){if(entry!=='esbuild')await symlink(join(source,'apps/merchant-console/node_modules',entry),join(deps,entry));}
await symlink(esbuild,join(deps,'esbuild'));
await cp(join(source,'internal/payproduct/testsupport/merchant-browser/controlled-auth.mjs'),join(destination,'apps/merchant-console/src/auth.js'));
execFileSync(process.execPath,[join(destination,'apps/merchant-console/scripts/build.mjs')],{stdio:'inherit'});
const artifact=join(destination,'apps/merchant-console/dist/app.js');const bytes=await readFile(artifact);
const head=execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
console.log(JSON.stringify({kind:'TEST_ONLY_CONTROLLED_AUTH_NOT_FOR_DEPLOYMENT',sourceHead:head,artifact,sha256:createHash('sha256').update(bytes).digest('hex')}));
