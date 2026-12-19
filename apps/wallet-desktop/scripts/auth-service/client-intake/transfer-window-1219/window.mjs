// Single process and one bounded operator message. READY means only that
// static code was loaded. No operator data is accepted from argv or env.
import {check} from '../../commissioning/stage.mjs';
import {limits} from '../transfer-current-1219/data.mjs';
import ops from '../transfer-install-1219/install.cjs';
import {prepareInstalled,rehearsal,discard} from './warm.mjs';
import {compareOriginals} from './fresh.mjs';

export async function readPins(stream){
  const size=6*65,raw=Buffer.alloc(size);
  let used=0;
  for await(const bytes of stream){
    check(Buffer.isBuffer(bytes)&&used+bytes.length<=size,'CURRENT_WINDOW_INPUT');
    used+=bytes.copy(raw,used);
  }
  check(used===size&&raw[size-1]===10,'CURRENT_WINDOW_MESSAGE');
  const args=raw.subarray(0,size-1).toString('latin1').split(' ');
  ops.pins(args);
  return Object.freeze(args);
}

async function main(){
  check(process.argv.length===3&&process.getuid()>0,'CURRENT_WINDOW_USAGE');
  if(process.argv[2]==='rehearse'){
    console.log(JSON.stringify(await rehearsal()));
    return;
  }
  check(process.argv[2]==='review','CURRENT_WINDOW_USAGE');
  const token=await prepareInstalled();
  try{
    console.error(JSON.stringify({...limits,phase:'READY_FOR_ONE_COMPARISON',
      readyAtMs:token.readyAt,...token.stats}));
    const raw=await readPins(process.stdin);
    const descriptor=await compareOriginals(token,raw);
    process.stdout.write(descriptor);
  }finally{discard(token);}
}
if(import.meta.main)try{await main();}catch(e){
  const code=/^[A-Z0-9_]{2,80}$/.test(e?.code)?e.code:'CURRENT_WINDOW_UNRESOLVED';
  console.error(JSON.stringify({...limits,state:'UNKNOWN',code}));
  process.exitCode=2;
}
