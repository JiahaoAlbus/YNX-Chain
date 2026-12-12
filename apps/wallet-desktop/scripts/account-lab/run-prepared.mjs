// Runs only from the explicit, isolated account acceptance command.
// Chain 85a9e9eaf975358358ff5feb962daee13b4b7b2b, darwin/arm64.
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const json = file => JSON.parse(readFileSync(file,'utf8'));
async function until(check, alive) {
  const deadline=Date.now()+60000;
  while (Date.now()<deadline) {
    assert.ok(alive(),'Local Chain process exited');
    try { if(await check())return; } catch {}
    await wait(300);
  }
  throw Error('Local consensus startup timeout');
}
async function get(url){
  const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(2000)});
  if(!r.ok)throw Error('Lab read failed');
  return r.json();
}
import {localEnv} from './prepare.mjs';
import {pathToFileURL} from 'node:url';
import {lstatSync} from 'node:fs';
import {createInterface} from 'node:readline';

// Verify that the ledger, endpoint and app still use the same genesis after an APK build or cold restart.
export function inspect(directory,configHash) {
  const cwd=realpathSync(directory),root=join(cwd,'chain');
  const env=localEnv(cwd);
  assert.equal(lstatSync(cwd).mode&0o077,0);
  assert.equal(lstatSync(cwd).uid,process.getuid());
  for (const file of ['freeze','config.json','record.json','chain/network-manifest.json','chain/bound-migration.json']) {
    const path=join(cwd,file);
    assert.equal(realpathSync(path),path);
    assert.ok(lstatSync(path).isFile());
  }
  assert.equal(sha(join(cwd,'config.json')),configHash);
  const {owner,base,manifest,migrationSHA256,config}=json(join(cwd,'record.json'));
  assert.match(owner,/^0x[0-9a-f]{40}$/);
  assert.ok(Number.isInteger(base)&&base>=38000&&base<47980);
  const port=base+12;
  assert.equal(sha(join(root,'network-manifest.json')),manifest);
  const m=json(join(root,'network-manifest.json')), migration=join(root,'bound-migration.json');
  const pins={nativeGenesisHash:json(migration).originalGenesisHash,cometGenesisSHA256:m.genesisHash,migrationStateHash:m.migrationStateHash};
  assert.equal(m.purpose,'local-ephemeral-consensus-quorum-only-not-for-remote-or-custody');
  assert.equal(m.nodes.length,4);
  assert.equal(new Set(m.nodes.map(n=>n.consensusAddress)).size,4);
  assert.equal(json(migration).stateHash,pins.migrationStateHash);
  assert.equal(sha(migration),migrationSHA256);
  assert.deepEqual(config,json(join(cwd,'config.json')));
  assert.deepEqual(config,{port,...pins});
  for (const [i,n] of m.nodes.entries()) {
    assert.equal(n.home,join(root,'validator-'+(i+1)));
    assert.equal(n.abciStatePath,join(n.home,'data/ynx-abci-state.json'));
    assert.equal(n.abciListen,'tcp://127.0.0.1:'+(base+8+i));
    assert.equal(n.rpcUrl,'http://127.0.0.1:'+(base+4+i));
    assert.equal(n.p2pListen,'tcp://127.0.0.1:'+(base+i));
    assert.equal(sha(join(n.home,'config/genesis.json')),pins.cometGenesisSHA256);
  }
  return {cwd,env,owner,base,port,m,migration,pins};
}

export async function startPrepared(directory,configHash,binaries) {
  const {cwd,env,owner,base,port,m,migration,pins}=inspect(directory,configHash);
  const normal = () => execFileSync('/usr/sbin/sysctl',['-n','kern.memorystatus_vm_pressure_level'],{encoding:'utf8'}).trim()==='1';
  if (!normal()) {
    console.log('Waiting for host memory pressure to return to normal before starting the isolated ledger.');
    await until(normal,()=>true);
  }
  const comet=join(binaries,'ynx-comet'), gateway=join(binaries,'ynx-bft-gatewayd');
  assert.equal(sha(comet),'34a1d4f30c467ac068a95b84da6dfe6414c080cc962180a668e70807b412fbad');
  assert.equal(sha(gateway),'c086dde31af909cdbb4c5141c27b6e48d43dc60e3cf90477cbe8180ba9f3e597');
  const children=new Set();
  function launch(cmd,args){
    const child=spawn(cmd,args,{env,cwd,stdio:'ignore'});
    children.add(child);
    child.on('error',()=>children.delete(child));
    child.once('exit',()=>children.delete(child));
    return child;
  }
  const signal=()=>{for(const c of children)c.kill('SIGTERM');};
  const stop=async()=>{
    signal();
    for(let i=0;i<120 && children.size;i++)await wait(100);
    assert.equal(children.size,0,'Local validators still shutting down');
    process.off('exit',signal);
  };
  process.on('exit',signal);
  try {
    assert.ok(normal(),'Host memory pressure at network launch');
    for(const [i,n] of m.nodes.entries()){
      assert.equal(n.rpcUrl,'http://127.0.0.1:'+(base+4+i));
      assert.equal(n.p2pListen,'tcp://127.0.0.1:'+(base+i));
      assert.equal(sha(join(n.home,'config/genesis.json')),pins.cometGenesisSHA256);
      launch(comet,['start','--home',n.home,'--migration-state',migration,'--abci-state',n.abciStatePath,
        '--abci-state-layout','block-journal','--consensus-genesis-sha256',pins.cometGenesisSHA256,
        '--original-genesis-hash',pins.nativeGenesisHash,'--bound-migration-state-hash',pins.migrationStateHash]);
    }
    await until(async()=>{
      for(const n of m.nodes){
        const state=(await get(n.rpcUrl+'/status')).result.sync_info;
        if(state.catching_up||Number(state.latest_block_height)<2)return false;
        const vs=(await get(n.rpcUrl+'/validators?height='+state.latest_block_height)).result.validators;
        assert.deepEqual(vs.map(v=>v.address).sort(),m.nodes.map(v=>v.consensusAddress).sort());
      }
      return true;
    },()=>children.size===4);
    const connect=async()=>{
      const g=launch(gateway,['-http','127.0.0.1:'+port,'-comet-rpc',m.nodes[0].rpcUrl,'-public-cutover-authorized=false']);
      await until(async()=>{
        const r=await get('http://127.0.0.1:'+port+'/accounts/'+owner+'/committed-observation?'+new URLSearchParams(pins));
        return r.owner===owner && r.balance==='1000' && r.nonce==='0';
      },()=>children.size===5);
      return g;
    };
    let g=await connect();
    return {config:JSON.stringify({port,...pins}),stop,
      async offline(){const exited=new Promise(resolve=>g.once('exit',resolve));assert.ok(g.kill('SIGTERM'));await exited;},
      async reconnect(){g=await connect();}};
  } catch(e){ await stop(); throw e; }
}

if (process.argv[1] && import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href) {
  assert.equal(process.argv.length,5);
  const lines=createInterface({input:process.stdin,terminal:false});
  const close=()=>lines.close();
  for(const s of ['SIGINT','SIGTERM','SIGHUP']) process.once(s,close);
  let chain;
  try {
    chain=await startPrepared(...process.argv.slice(2));
    console.log('READY',chain.config);
    let online=true;
    if(!lines.closed) for await(const command of lines) {
      if(command==='stop')break;
      if(command==='offline' && online){await chain.offline();online=false;console.log('OFFLINE');}
      else if(command==='reconnect' && !online){await chain.reconnect();online=true;console.log('ONLINE');}
      else console.log('Expected offline, reconnect or stop.');
    }
  } finally {
    close();
    if(chain)await chain.stop();
  }
}
