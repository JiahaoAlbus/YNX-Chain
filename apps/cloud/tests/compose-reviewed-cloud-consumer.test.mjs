import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,symlink,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run=promisify(execFile);
const script=fileURLToPath(new URL('../scripts/compose-reviewed-cloud-consumer.mjs',import.meta.url));
const sha=data=>createHash('sha256').update(data).digest('hex');
const original=await readFile(script,'utf8');
const marker=/\/\/ BEGIN FIXED PROFILE\n[\s\S]*?\/\/ END FIXED PROFILE/;
assert.match(original,marker);

function octal(buffer,start,length,n){buffer.write(n.toString(8).padStart(length-1,'0')+'\0',start,length,'ascii');}
function makeTar(entries){
  const blocks=[];
  for(const entry of entries){
    const name=entry.relative,data=Buffer.from(entry.data),header=Buffer.alloc(512);
    header.write(name,0,100,'utf8');octal(header,100,8,entry.mode);octal(header,108,8,0);octal(header,116,8,0);
    octal(header,124,12,data.length);octal(header,136,12,0);header.fill(32,148,156);
    header[156]=(entry.kind??'0').charCodeAt(0);header.write('ustar\0',257,6,'ascii');header.write('00',263,2,'ascii');
    octal(header,148,8,header.reduce((sum,b)=>sum+b,0));
    const padding=Buffer.alloc((512-data.length%512)%512);blocks.push(header,data,padding);
  }
  blocks.push(Buffer.alloc(1024));return gzipSync(Buffer.concat(blocks));
}

async function makeFixture(options={}){
  const root=await mkdtemp(join(tmpdir(),'cloud-consumer-test-'));
  const base=join(root,'base'),overlay=join(root,'overlay'),out=join(root,'output');
  await mkdir(base);await mkdir(overlay);
  const entries=options.entries??[
    {relative:'apps/cloud/cmd/ynx-cloudd/ide_runtime.go',data:'base-runtime',mode:0o600},
    {relative:'internal/cloud/parent.go',data:'base-parent',mode:0o644},
    {relative:'internal/securelink/identity.go',data:'base-link',mode:0o600}
  ];
  const changes=options.changes??[
    {relative:'apps/cloud/cmd/ynx-cloudd/ide_runtime.go',data:'overlay-runtime'},
    {relative:'internal/cloud/extra.go',data:'overlay-extra'}
  ];
  const archive=makeTar(options.tarEntries??entries),archivePath=join(base,'source.tar.gz');
  const baseManifest={schema:'synthetic-base/1',sourceFiles:entries.length,
    sourceArchive:{sha256:sha(archive),bytes:archive.length},
    files:entries.map(e=>({relative:e.relative,bytes:Buffer.byteLength(e.data),sha256:sha(e.data),mode:e.mode}))};
  const baseBytes=Buffer.from(JSON.stringify(baseManifest));
  await writeFile(archivePath,archive);await writeFile(join(base,'INPUT-MANIFEST.json'),baseBytes);
  const overlayRoot=join(overlay,'inputs-synthetic');await mkdir(overlayRoot);
  for(const e of changes){const path=join(overlayRoot,e.relative);await mkdir(dirname(path),{recursive:true});await writeFile(path,e.data);}
  const overlayText=changes.map(e=>sha(e.data)+'  inputs-synthetic/'+e.relative+'\n').join('');
  const overlayManifest=join(overlay,'INPUT-SYNTHETIC-SHA256.txt');await writeFile(overlayManifest,overlayText);
  const descriptionTarget=join(root,'forged-description-target'),overlayDescription=join(overlay,'overlay-synthetic.json');
  const descriptionText=JSON.stringify({Replace:{[descriptionTarget]:join(overlayRoot,changes[0].relative)}});
  await writeFile(overlayDescription,descriptionText);
  const profile={baseManifestFile:'INPUT-MANIFEST.json',baseManifestSHA256:sha(baseBytes),
    baseArchiveFile:'source.tar.gz',baseArchiveSHA256:sha(archive),baseArchiveBytes:archive.length,
    baseSchema:'synthetic-base/1',baseCount:entries.length,overlayManifestFile:'INPUT-SYNTHETIC-SHA256.txt',
    overlayManifestSHA256:sha(overlayText),overlayDescriptionFile:'overlay-synthetic.json',overlayDescriptionSHA256:sha(descriptionText),
    overlayDirectory:'inputs-synthetic',overlayCount:changes.length,
    overlayRevision:'synthetic-only',blockReason:''};
  const runner=join(root,'synthetic-runner.mjs');
  async function repin(){
    const replacement='// BEGIN FIXED PROFILE\nconst PROFILE=Object.freeze('+JSON.stringify(profile)+');\n// END FIXED PROFILE';
    await writeFile(runner,original.replace(marker,replacement));
  }
  await repin();
  return {root,base,overlay,out,overlayRoot,archivePath,overlayManifest,overlayDescription,descriptionTarget,profile,runner,repin,entries,changes,baseManifest};
}

async function withFixture(fn,options){
  const fixture=await makeFixture(options);
  try{await fn(fixture);}finally{await rm(fixture.root,{recursive:true,force:true});}
}

async function invoke(f,out=f.out){return run(process.execPath,[f.runner,f.base,f.overlay,out]);}
async function refused(promise,pattern){
  await assert.rejects(promise,e=>{assert.equal(e.code,1);assert.match(e.stderr,pattern);return true;});
}
async function absent(path){await assert.rejects(readFile(path),{code:'ENOENT'});}

test('caller-supplied pins cannot replace the fixed V12 profile',async()=>withFixture(async f=>{
  await refused(run(process.execPath,[script,f.base,f.overlay,f.out],{env:{...process.env,P04_BASE_PIN:f.profile.baseManifestSHA256,P04_OVERLAY_PIN:f.profile.overlayManifestSHA256}}),/Base manifest SHA-256 differs/);
  await refused(run(process.execPath,[script,f.base,f.overlay,f.out,'--pin=caller-controlled']),/Usage:/);
  await absent(f.out);
}));

test('synthetic pinned closure materializes ADD and MOD and independently reads every output',async()=>withFixture(async f=>{
  const forgedTarget=join(f.root,'forged-target');
  await writeFile(join(f.overlay,'overlay-v6.json'),JSON.stringify({Replace:{[forgedTarget]:join(f.overlayRoot,f.changes[1].relative)}}));
  const {stdout}=await invoke(f),result=JSON.parse(stdout);
  assert.equal(result.files,4);assert.equal(result.approved,false);assert.equal(result.build,false);assert.equal(result.deployed,false);
  const raw=await readFile(result.manifest),receipt=JSON.parse(raw);
  assert.equal(sha(raw),result.manifestSHA256);assert.deepEqual(receipt.base.originalManifest,f.baseManifest);
  assert.equal(receipt.base.verifiedMembers,3);assert.equal(receipt.overlay.files.length,2);
  assert.equal(receipt.overlay.descriptionSHA256,f.profile.overlayDescriptionSHA256);
  assert.deepEqual(receipt.overlay.files.map(x=>x.kind),['MOD','ADD']);
  assert.equal(receipt.overlay.files[0].beforeSHA256,sha('base-runtime'));
  assert.equal(receipt.overlay.files[0].sha256,sha('overlay-runtime'));
  assert.equal(receipt.previousValidation,null);assert.equal(receipt.sourceOnly,true);assert.equal(receipt.goTested,false);assert.equal(receipt.release,false);
  assert.equal(receipt.approved,false);assert.equal(receipt.build,false);assert.equal(receipt.deployed,false);assert.equal(receipt.signed,false);
  assert.deepEqual(receipt.admission,{registeredSDKActor:'NOT_SUPPLIED',rootARow:'NOT_SUPPLIED'});
  for(const row of receipt.output.files){
    const path=join(f.out,row.relative),data=await readFile(path);
    assert.equal(data.length,row.bytes);assert.equal(sha(data),row.sha256);assert.equal((await stat(path)).mode&0o777,row.mode);
  }
  assert.equal(await readFile(join(f.out,f.changes[0].relative),'utf8'),'overlay-runtime');
  assert.equal(await readFile(join(f.out,f.changes[1].relative),'utf8'),'overlay-extra');
  await absent(forgedTarget);await absent(f.descriptionTarget);
}));

test('changed base or overlay bytes are rejected before output exists',async()=>{
  await withFixture(async f=>{
    await writeFile(join(f.base,'INPUT-MANIFEST.json'),'{}');
    await refused(invoke(f),/Base manifest SHA-256 differs/);await absent(f.out);
  });
  await withFixture(async f=>{
    await writeFile(f.archivePath,'tampered');
    await refused(invoke(f),/Base archive (size|SHA-256) differs/);await absent(f.out);
  });
  await withFixture(async f=>{
    await writeFile(join(f.overlayRoot,f.changes[1].relative),'tampered');
    await refused(invoke(f),/Overlay source .* SHA-256 differs/);await absent(f.out);
  });
  await withFixture(async f=>{
    const forged=(await readFile(f.overlayManifest,'utf8'))+'\n';
    await writeFile(f.overlayManifest,forged);
    await refused(run(process.execPath,[f.runner,f.base,f.overlay,f.out],{env:{...process.env,P04_OVERLAY_PIN:sha(forged)}}),/Overlay manifest SHA-256 differs/);
    await absent(f.out);
  });
  await withFixture(async f=>{
    await writeFile(f.overlayDescription,'{"Replace":{}}');
    await refused(invoke(f),/Overlay description SHA-256 differs/);await absent(f.out);
  });
});

test('missing, extra and symlinked overlay leaves are rejected before output exists',async()=>{
  await withFixture(async f=>{
    await rm(join(f.overlayRoot,f.changes[1].relative));
    await refused(invoke(f),/Incomplete overlay source closure/);await absent(f.out);
  });
  await withFixture(async f=>{
    await writeFile(join(f.overlayRoot,'internal/cloud/unlisted.go'),'extra');
    await refused(invoke(f),/Unexpected overlay file/);await absent(f.out);
  });
  await withFixture(async f=>{
    const path=join(f.overlayRoot,f.changes[1].relative),outside=join(f.root,'outside.go');
    await writeFile(outside,f.changes[1].data);await rm(path);await symlink(outside,path);
    await refused(invoke(f),/Symlink in overlay source/);await absent(f.out);
  });
});

test('symlinked base archive is refused even when it points to matching bytes',async()=>withFixture(async f=>{
  const elsewhere=join(f.root,'archive-copy');
  await writeFile(elsewhere,await readFile(f.archivePath));await rm(f.archivePath);await symlink(elsewhere,f.archivePath);
  await refused(invoke(f),/Symlink path refused/);await absent(f.out);
}));

test('escape, duplicate archive members and non-regular archive members fail closed',async()=>{
  await withFixture(async f=>{
    const line=sha('fake')+'  inputs-synthetic/../escape.go\n';
    await writeFile(f.overlayManifest,line);f.profile.overlayManifestSHA256=sha(line);f.profile.overlayCount=1;await f.repin();
    await refused(invoke(f),/Unsafe relative source path/);await absent(f.out);
  });
  const one={relative:'internal/cloud/a.go',data:'a',mode:0o600};
  await withFixture(async f=>{
    await refused(invoke(f),/Unexpected, duplicate, or mismatched tar member/);await absent(f.out);
  },{entries:[one],tarEntries:[one,one],changes:[{relative:'internal/cloud/new.go',data:'new'}]});
  await withFixture(async f=>{
    await refused(invoke(f),/Non-regular tar member refused/);await absent(f.out);
  },{entries:[one],tarEntries:[{...one,kind:'2'}],changes:[{relative:'internal/cloud/new.go',data:'new'}]});
});

test('an individually mismatched archive leaf fails even with a pinned archive digest',async()=>{
  const one={relative:'internal/cloud/a.go',data:'a',mode:0o600};
  await withFixture(async f=>{
    await refused(invoke(f),/Base member internal\/cloud\/a.go SHA-256 differs/);await absent(f.out);
  },{entries:[one],tarEntries:[{...one,data:'b'}],changes:[{relative:'internal/cloud/new.go',data:'new'}]});
});

test('overlapping output, symlinked parent, existing output and caller pin replacement are refused',async()=>withFixture(async f=>{
  const nested=join(f.base,'candidate');
  await refused(invoke(f,nested),/Input\/output roots overlap/);await absent(nested);
  const alias=join(f.root,'alias');await symlink(f.root,alias,'dir');
  await refused(invoke(f,join(alias,'candidate')),/Symlink path refused/);await absent(f.out);
  await mkdir(f.out);await refused(invoke(f),/Output already exists/);
  await refused(run(process.execPath,[f.runner,f.base,f.overlay,join(f.root,'other'),'--overlay-pin=anything']),/Usage:/);
}));

test('file-directory collisions are rejected before the first output write',async()=>{
  const parent={relative:'internal/cloud/path.go',data:'base',mode:0o600};
  await withFixture(async f=>{
    await refused(invoke(f),/Conflicting output path/);await absent(f.out);
  },{entries:[parent],changes:[{relative:'internal/cloud/path.go/child.go',data:'child'}]});
});
