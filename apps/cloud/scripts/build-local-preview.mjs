// Build the local-only macOS application in a fresh, private directory.
// Never reuse an existing app, service state, distribution identity or archive.
import {execFileSync} from 'node:child_process';
import {mkdir, realpath, readFile, writeFile} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const [target,...extra]=process.argv.slice(2);
if(process.platform!=='darwin'||process.arch!=='arm64'||!target||!isAbsolute(target)||extra.length)
  throw Error('Usage on Apple silicon: node apps/cloud/scripts/build-local-preview.mjs ABS_FRESH_DIRECTORY');
const repo=await realpath(fileURLToPath(new URL('../../../',import.meta.url)));
const out=join(await realpath(dirname(target)),basename(target));
const rel=relative(repo,out);
if(rel!=='..'&&!rel.startsWith('..'+sep))throw Error('Use a build directory outside this checkout');
process.umask(0o077);
await mkdir(out,{mode:0o700});
const run=(exe,args)=>execFileSync(exe,args,{cwd:repo,encoding:'utf8',
  env:{...process.env,GOWORK:'off',GOFLAGS:'',GOOS:'darwin',GOARCH:'arm64'}});
const backend=join(out,'ynx-cloudd'),launcher=join(out,'CloudPreview');
const swift='apps/cloud/preview/Launcher.swift',packageScript='apps/cloud/scripts/package-local-preview.mjs';
const digest=async path=>createHash('sha256').update(await readFile(path)).digest('hex');
const sources=[swift,packageScript,'apps/cloud/scripts/build-local-preview.mjs','go.mod','go.sum'];
const packages=run('go',['list','-mod=readonly','-deps','-f','{{if and .Module .Module.Main}}{{range .GoFiles}}{{$.Dir}}/{{.}}{{"\\n"}}{{end}}{{end}}','./apps/cloud/cmd/ynx-cloudd']);
for(const path of packages.split('\n').filter(Boolean))sources.push(relative(repo,path));
const hashes={};
for(const file of sources)hashes[file]=await digest(join(repo,file));
const args=['build','-mod=readonly','-trimpath','-p','2','-o',backend,'./apps/cloud/cmd/ynx-cloudd'];
run('go',args);
run('swiftc',['-swift-version','5','-target','arm64-apple-macosx13.0','-module-cache-path',join(out,'swift-modules'),'-O','-o',launcher,swift]);
for(const file of sources)if(hashes[file]!==await digest(join(repo,file)))throw Error('Build input changed: '+file);
const dist=join(out,'dist');
const result=run(process.execPath,[packageScript,backend,launcher,dist]);
const manifest=JSON.parse(await readFile(join(dist,'BUILD.json'),'utf8'));
if(manifest.mode!=='LOCAL_PUBLIC_DEVELOPMENT_ONLY'||manifest.productionRelease!==false||
   manifest.realWallet!==false||await digest(join(dist,manifest.archive.name))!==manifest.archive.sha256)
  throw Error('Unexpected preview output');
await writeFile(join(out,'BUILD-INPUTS.json'),JSON.stringify({
  go:run('go',['version']).trim(),swift:run('swiftc',['-version']).trim(),node:process.version,
  localSourceSHA256:hashes,manifestSHA256:await digest(join(dist,'BUILD.json'))
},null,2)+'\n',{flag:'wx'});
process.stdout.write(result);
