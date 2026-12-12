// Runs only from the explicit, isolated account acceptance command.
// Chain 85a9e9eaf975358358ff5feb962daee13b4b7b2b, darwin/arm64.
import {spawn,execFileSync} from 'node:child_process';
import {createHash,randomInt} from 'node:crypto';
import {readFileSync,mkdtempSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {createServer} from 'node:net';

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const json = file => JSON.parse(readFileSync(file,'utf8'));
async function reserve() {
  for (let i=0;i<12;i++) {
    const base=randomInt(38000,47980),servers=[];
    try {
      for(let offset=0;offset<13;offset++) {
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
export async function start(address, generator, binaries) {
  const normal = () => execFileSync('/usr/sbin/sysctl',['-n','kern.memorystatus_vm_pressure_level'],{encoding:'utf8'}).trim()==='1';
  if (!normal()) {
    console.log('Waiting for host memory pressure to return to normal before starting the isolated ledger.');
    await until(normal,()=>true);
  }
  const {evmAddressFromYNX}=await import('@ynx-chain/wallet-auth');
  const owner=evmAddressFromYNX(address).toLowerCase();
  const comet=join(binaries,'ynx-comet'), gateway=join(binaries,'ynx-bft-gatewayd');
  assert.equal(sha(comet),'34a1d4f30c467ac068a95b84da6dfe6414c080cc962180a668e70807b412fbad');
  assert.equal(sha(gateway),'c086dde31af909cdbb4c5141c27b6e48d43dc60e3cf90477cbe8180ba9f3e597');
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'ynx-ledger-'))),root=join(cwd,'chain');
  const env={PATH:'/usr/bin:/bin',HOME:cwd,TMPDIR:cwd,GOMAXPROCS:'1',GOMEMLIMIT:'192MiB',YNX_MUTATION_FREEZE_FILE:join(cwd,'freeze')};
  writeFileSync(env.YNX_MUTATION_FREEZE_FILE,'',{mode:0o600});
  const base=await reserve(), port=base+12;
  execFileSync(realpathSync(generator),['-output',root,'-owner',owner,'-p2p',String(base),'-rpc',String(base+4),'-abci',String(base+8)],{cwd,env,timeout:20000});
  const m=json(join(root,'network-manifest.json')), migration=join(root,'bound-migration.json');
  const pins={nativeGenesisHash:json(migration).originalGenesisHash,cometGenesisSHA256:m.genesisHash,migrationStateHash:m.migrationStateHash};
  assert.equal(m.purpose,'local-ephemeral-consensus-quorum-only-not-for-remote-or-custody');
  assert.equal(m.nodes.length,4);
  assert.equal(new Set(m.nodes.map(n=>n.consensusAddress)).size,4);
  assert.equal(json(migration).stateHash,pins.migrationStateHash);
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
