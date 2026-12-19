// Read a materialize.mjs candidate without launching it or reading service state.
// This check never supplies an approved hash or a daemon identity.
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {lstatSync,realpathSync,readdirSync} from 'node:fs';
import {check,file,sha} from '../../../../scripts/auth-service/commissioning/stage.mjs';
const modules='apps/wallet-desktop/scripts/auth-service/transaction-profile/';
const product='node_modules/@ynx-chain/wallet-auth/product-session-registry.json';
const registry='5f2ea2546573903d684c2d19f0b568185f043130e44d50e537612deeac579bb6';
const release='4e306d5c916befdfddadb715b82fccd00dcd41e00eca6e52a5772e3ef94a7892';
const flags={dataOnly:true,installed:false,registered:false,current:false,authorized:false,transactionAuthorized:false};
export function runtimeInputs(bytes){
  check(bytes.length>0&&bytes.length<=1048576&&bytes.at(-1)===10,'PQ_REGISTER_RUNTIME_SIZE');
  const rows=new Map();
  let last='';
  for(const line of bytes.toString('latin1').slice(0,-1).split('\n')){
    const match=/^([0-9a-f]{64})\t([a-zA-Z0-9._/+@-]{1,957})$/.exec(line);
    check(match&&match[2]>last&&match[2].split('/').every(p=>p&&p!=='.'&&p!=='..'&&p.length<=255),
      'PQ_REGISTER_RUNTIME_INDEX');
    rows.set(last=match[2],match[1]);
  }
  check(rows.has('node')&&rows.get(product)===registry,'PQ_REGISTER_RUNTIME_GRAPH');
  for(const name of ['commission','first-use','entry','channel','ledger','review','wire','selection','live','service']){
    const path=(name==='service'?'':modules)+name+'.mjs';
    check(rows.has(path),'PQ_REGISTER_RUNTIME_INCOMPLETE');
    const original=new URL('../../../../scripts/auth-service/transaction-profile/'+name+'.mjs',import.meta.url);
    check(rows.get(path)===sha(file(fileURLToPath(original))),'PQ_REGISTER_SERVICE_DRIFT');
  }
  return rows;
}
export function inspectRuntime(raw){
  const root=resolve(raw);
  check(root===raw&&realpathSync.native(root)===root,'PQ_REGISTER_RUNTIME_PATH');
  const manifest=join(root,'runtime.tsv'),receipt=join(root,'REVIEW.json'),tree=join(root,'runtime');
  const status=file(receipt),r=JSON.parse(status),tsv=file(manifest),rows=runtimeInputs(tsv);
  check(r.version===1&&r.executableIncluded===true&&r.installed===false&&r.authorized===false&&
    r.inputRelease===release&&r.inventorySHA256===sha(tsv)&&r.clientRegistry===registry&&
    r.graph?.count===rows.size&&lstatSync(tree).isDirectory(),'PQ_REGISTER_RUNTIME_BUILD');
  // Never read unexpected file contents. Follow exactly the same deterministic
  // traversal order as the service graph's materialize.mjs inventory.
  const entries=[];
  function walk(dir){
    for(const leaf of readdirSync(join(tree,dir)).sort()){
      const name=join(dir,leaf),target=join(tree,name),st=lstatSync(target);
      if(st.isDirectory()){
        check([...rows.keys()].some(p=>p.startsWith(name+'/')),'PQ_REGISTER_RUNTIME_EXTRA');
        walk(name);
      }else{
        check(st.isFile()&&rows.has(name)&&st.size>0&&st.size<=1073741824,'PQ_REGISTER_RUNTIME_EXTRA');
        const value=file(target),digest=sha(value);
        check(digest===rows.get(name),'PQ_REGISTER_RUNTIME_FILE');
        entries.push([name,value.length,digest]);
      }
    }
  }
  walk('');
  const graph={count:entries.length,digest:sha(JSON.stringify(entries))};
  check(graph.count===rows.size&&graph.digest===r.graph.digest&&file(manifest).equals(tsv)&&file(receipt).equals(status),
    'PQ_REGISTER_RUNTIME_CHANGED');
  return {...flags,graph,runtimeDigest:sha(tsv),registrySHA256:registry};
}
if(import.meta.main){
  try{
    check(process.argv.length===3,'PQ_REGISTER_RUNTIME_USAGE');
    console.log(JSON.stringify(inspectRuntime(process.argv[2])));
  }catch(e){
    const code=/^PQ_REGISTER_[A-Z0-9_]+$/.test(e?.code)?e.code:'PQ_REGISTER_RUNTIME_REFUSED';
    console.error(JSON.stringify({code,...flags}));process.exitCode=1;
  }
}
