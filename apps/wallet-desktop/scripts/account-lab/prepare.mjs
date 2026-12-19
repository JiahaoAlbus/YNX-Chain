// Runs only from the explicit, isolated account acceptance command.
// Chain 85a9e9eaf975358358ff5feb962daee13b4b7b2b, darwin/arm64.
import {execFileSync} from 'node:child_process';
import {createHash,randomInt} from 'node:crypto';
import {readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const json = file => JSON.parse(readFileSync(file,'utf8'));
async function reserve() {
  for (let i=0;i<12;i++) {
    const base=randomInt(38000,47980),servers=[];
    try {
      for(let offset=0;offset<14;offset++) {
        const srv=createServer();
        servers.push(srv);
        await new Promise((resolve,reject)=>srv.once('error',reject).listen(base+offset,'127.0.0.1',resolve));
      }
      return base;
    } catch(e) { if(e.code!=='EADDRINUSE') throw e; }
    finally { for (const srv of servers) if(srv.listening)srv.close(); }
  }
  throw Error('No free local port range');
}
import {mkdirSync,lstatSync} from 'node:fs';

export function localEnv(cwd) {
  return {PATH:'/usr/bin:/bin',HOME:cwd,TMPDIR:cwd,GOMAXPROCS:'1',GOMEMLIMIT:'192MiB',YNX_MUTATION_FREEZE_FILE:join(cwd,'freeze')};
}

// The original build included its working directory. The second image is
// built from the same source in two clean directories using Go -trimpath.
// Never take a replacement pin from a CLI argument or a Gateway response.
const generators=new Set([
  'a1a85fc0e60f0bc6fdfd4b566e4d6156ccb9223f20c3528892da71796d346e5c',
  '1589268718468b87cdd51db2f88287f7fad14f7604387e557100ef632be087f8'
]);
export function loadGenerator(input) {
  const path=realpathSync(input),st=lstatSync(path);
  assert.ok(st.isFile()&&st.size>0&&st.size<64*1024*1024,'generator file required');
  const bytes=readFileSync(path),pin=createHash('sha256').update(bytes).digest('hex');
  assert.ok(generators.has(pin),'unexpected generator');
  return (cwd,env,root,owner,base)=>{
    const dest=join(cwd,'lab-generator'),dir=lstatSync(cwd);
    assert.ok(dir.isDirectory()&&dir.uid===process.getuid()&&(dir.mode&0o077)===0);
    writeFileSync(dest,bytes,{flag:'wx',mode:0o500});
    assert.equal(sha(dest),pin);
    execFileSync(dest,['-output',root,'-owner',owner,'-p2p',String(base),'-rpc',String(base+4),'-abci',String(base+8)],{cwd,env,timeout:20000});
    assert.equal(sha(dest),pin);
  };
}
// A new ledger is prepared only before an APK build, never on cold start.
export async function prepare(directory,owner,generator) {
  assert.match(owner,/^0x[0-9a-f]{40}$/);
  const generate=loadGenerator(generator);
  mkdirSync(directory,{mode:0o700});
  const cwd=realpathSync(directory),root=join(cwd,'chain');
  const env=localEnv(cwd);
  writeFileSync(env.YNX_MUTATION_FREEZE_FILE,'',{mode:0o600});
  const base=await reserve(), port=base+12;
  generate(cwd,env,root,owner,base);
  const m=json(join(root,'network-manifest.json')), migration=join(root,'bound-migration.json');
  const pins={nativeGenesisHash:json(migration).originalGenesisHash,cometGenesisSHA256:m.genesisHash,migrationStateHash:m.migrationStateHash};
  assert.equal(m.purpose,'local-ephemeral-consensus-quorum-only-not-for-remote-or-custody');
  assert.equal(m.nodes.length,4);
  assert.equal(new Set(m.nodes.map(n=>n.consensusAddress)).size,4);
  assert.equal(json(migration).stateHash,pins.migrationStateHash);
  const config={port,...pins};
  const save=(name,data)=>writeFileSync(join(cwd,name),JSON.stringify(data)+'\n',{mode:0o600,flag:'wx'});
  const manifest=sha(join(root,'network-manifest.json'));
  save('record.json',{owner,base,manifest,migrationSHA256:sha(migration),config});
  save('config.json',config);
  return config;
}
if (import.meta.main) {
  assert.equal(process.argv.length,5);
  console.log(JSON.stringify(await prepare(...process.argv.slice(2))));
}
