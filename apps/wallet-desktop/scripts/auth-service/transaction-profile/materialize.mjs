// Create the private, reviewable runtime graph. Never modify a signed input,
// copy credential material, register a root, run the listener, or install.
import {dirname,join,resolve,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {existsSync,lstatSync,realpathSync,mkdirSync,writeFileSync,symlinkSync,readdirSync} from 'node:fs';
import {inventory,file,check,sha} from '../commissioning/stage.mjs';
import {inspectSource,placementEdges} from '../native-registry/bootstrap/installer/inspect-build.mjs';
import {verifyFacts} from '../native-registry/bootstrap/installer/pack-runtime.mjs';
const jointPin='160fccf5eb14cd1a16060375c620ceda0371ec9e8e9f4128ee81013df7fb674b';
const digest='4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892';
const sdkPath='node_modules/@ynx-chain/wallet-auth';
const app='apps/wallet-desktop',service=app+'/scripts/auth-service/transaction-profile';
const trace=`
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
const read=new Set();
registerHooks({load(url,context,next){
 if(url.startsWith('node:'))return next(url,context);
 if(!url.startsWith('file:'))throw Error('not a file');
 read.add(fileURLToPath(url));
 return next(url,context);
}});
const {serve}=await import('./apps/wallet-desktop/scripts/auth-service/transaction-profile/entry.mjs');
const {validateFirstDecisionDATA}=await import('./apps/wallet-desktop/scripts/auth-service/transaction-profile/commission.mjs');
if(typeof serve!=='function'||typeof validateFirstDecisionDATA!=='function')throw Error('no service');
process.stdout.write(JSON.stringify([...read].sort()));
`;
function capture(base,node,sdk){
 const raw=execFileSync(node,['--no-global-search-paths','--no-addons','--input-type=module','--eval',trace],
   {cwd:base,env:{LANG:'C',TZ:'UTC'},maxBuffer:4194304,timeout:10000});
 const all=new Set();
 for(const name of JSON.parse(raw)){
   let dest;
   if(name.startsWith(sdk+'/')){
     dest=join(sdkPath,relative(sdk,name));
     for(let folder=dirname(name);folder.startsWith(sdk+'/')||folder===sdk;folder=dirname(folder)){
       const p=join(folder,'package.json');
       if(existsSync(p))all.add(join(sdkPath,relative(sdk,p)));
     }
   }else{
     dest=relative(base,name);
     check(dest.startsWith(service+'/')||dest.startsWith(app+'/src/'),'PROFILE_GRAPH_OUTSIDE');
   }
   check(/\.(mjs|cjs|js|json)$/.test(dest),'PROFILE_GRAPH_TYPE');all.add(dest);
 }
 all.add(sdkPath+'/product-session-registry.json');
 all.add('service.mjs');
 return [...all].sort();
}
function put(p,bytes,mode=0o600){
 mkdirSync(dirname(p),{recursive:true,mode:0o700});
 writeFileSync(p,bytes,{flag:'wx',mode});
 check(sha(file(p))===sha(bytes),'PROFILE_STAGE_WRITE');
}
function safeName(n){
 check(typeof n==='string'&&n.length<958&&/^[a-zA-Z0-9._/+@-]+$/.test(n)&&
    n.split('/').every(v=>v!=='.'&&v!=='..'&&v&&v.length<=255),'PROFILE_GRAPH_PATH');
}
function packNode(args,joint,runtime){
 const [source,build,review]=args;
 const inputs=inspectSource(source,build,joint);
 const receipt=JSON.parse(file(join(review,'REVIEW.json')));
 verifyFacts(inputs,receipt);
 const bin=join(review,'node.arm64');
 const bytes=file(bin);
 check(sha(bytes)===receipt.executableSHA256&&sha(file(join(build,'node-v26.7.0/out/Release/node')))===sha(bytes),
    'PROFILE_RUNTIME_PIN');
 const node=join(runtime,'node');
 put(node,bytes,0o700);
 const opt={encoding:'utf8',env:{PATH:'/usr/bin:/bin',LANG:'C'},timeout:10000};
 const edges=placementEdges(execFileSync('/usr/bin/otool',['-arch','arm64','-l',node],opt));
 check(JSON.stringify(edges)===JSON.stringify(receipt.dependencies),'PROFILE_RUNTIME_EDGES');
 execFileSync('/usr/bin/codesign',['--verify','--strict',node],opt);
 return node;
}
function stage(args){
 const [joint,out,...nodeInput]=args;
 check(process.getuid()!==0&&process.platform==='darwin'&&process.arch==='arm64'&&process.versions.node==='26.7.0'&&
   process.versions.openssl==='3.6.4'&&process.execArgv.includes('--no-addons')&&
   (nodeInput.length===0||nodeInput.length===3)&&[joint,out,...nodeInput].every(x=>resolve(x)===x),
   'PROFILE_RUNTIME_ARGUMENTS');
 const parent=lstatSync(dirname(out)),release=join(joint,'release'),sdk=join(release,'packages/wallet-auth');
 check(realpathSync(dirname(out))===dirname(out)&&parent.uid===process.getuid()&&parent.isDirectory()&&
   (parent.mode&0o7777)===0o700&&sha(file(join(joint,'UNADMITTED.json')))===jointPin&&
   inventory(release).digest===digest,'PROFILE_RUNTIME_INPUTS');
 mkdirSync(out,{mode:0o700});
 const scan=join(out,'scan'),runtime=join(out,'runtime');
 mkdirSync(runtime,{mode:0o700});
 const node=nodeInput.length?packNode(nodeInput,joint,runtime):process.execPath;
 // This private build probe is outside the deliverable. Final closure is
 // re-resolved in a fresh process with only regular files and no linked SDK.
 mkdirSync(dirname(join(scan,sdkPath)),{recursive:true,mode:0o700});
 symlinkSync(sdk,join(scan,sdkPath));
 for(const module of ['channel','entry','ledger','live','review','selection','wire','first-use','commission'])
   put(join(scan,service,module+'.mjs'),file(join(import.meta.dirname,module+'.mjs')));
 const src=resolve(import.meta.dirname,'../../../src');
 function copy(p){
   for(const name of readdirSync(p)){
    const full=join(p,name),s=lstatSync(full);
    if(s.isDirectory())copy(full);
    else if(/\.(js|mjs|json)$/.test(name))put(join(scan,app,'src',relative(src,full)),file(full));
   }
 }
 copy(src);
 put(join(scan,'service.mjs'),file(join(import.meta.dirname,'service.mjs')));
 const list=capture(scan,node,sdk),rows=[];
 for(const dest of list){
   safeName(dest);
   const f=dest.startsWith(sdkPath+'/')?join(sdk,relative(sdkPath,dest)):join(scan,dest);
   const bytes=file(f);
   put(join(runtime,dest),bytes);
   rows.push([dest,sha(bytes)]);
 }
 check(inventory(release).digest===digest,'PROFILE_RUNTIME_SOURCE_CHANGED');
 const result=capture(runtime,node,join(runtime,sdkPath));
 check(JSON.stringify(list)===JSON.stringify(result),'PROFILE_RUNTIME_CLOSURE');
 if(nodeInput.length)rows.push(['node',sha(file(node))]);
 rows.sort((a,b)=>a[0]<b[0]?-1:a[0]===b[0]?0:1);
 const graph=inventory(runtime);
 check(graph.count===rows.length,'PROFILE_RUNTIME_EXTRA');
 const table=rows.map(([n,h])=>h+'\t'+n+'\n').join('');
 put(join(out,nodeInput.length?'runtime.tsv':'MODULES_ONLY.tsv'),table);
 const status={version:1,graph,clientRegistry:sha(file(join(runtime,sdkPath,'product-session-registry.json'))),
   executableIncluded:!!nodeInput.length,inventorySHA256:sha(table),inputRelease:digest,installed:false,authorized:false};
 put(join(out,'REVIEW.json'),JSON.stringify(status)+'\n');
 console.log(JSON.stringify(status));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)stage(process.argv.slice(2));
