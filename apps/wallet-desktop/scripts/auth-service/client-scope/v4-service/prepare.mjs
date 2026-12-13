// Apply this review delta only to a new isolated SDK tree. No current or
// Native selection changes. Restore by rebuilding the pinned compose input.
import {cpSync, mkdirSync, lstatSync, realpathSync, writeFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifiedWalletReview,inventory,check,file,sha} from '../../commissioning/stage.mjs';

const service='scripts/ynx-wallet-gatewayd.mjs';
const host='src/product-session-gateway-node-host.js';
const daemon='src/product-pair-session-v4-daemon.js';
const source='src/product-pair-session-v4-source.js';
const store='src/product-pair-session-v4-store.js';
const route='src/wallet-v4-route.mjs';
const adapter='apps/wallet-desktop/scripts/auth-service/client-scope/wallet-current.mjs';
const parents={
  [service]:'23b163ae4d9c825f84a2bff474e5f1cb5e15b2f42ab3ca5f9a5a9995dda7757e',
  [host]:'4214fb45572fb4696db941fd4a6d63cd698cfcdad5eee2f22ae68098491c82de',
  [daemon]:'1610feac2427820fc2f10fcb669dc5d7aa3f11ff9b1c59188a507ef3203b16af',
  [source]:'2d9f1268bf91f8f1608e72deaf24313b746bb989240d25c9a511efc656304965',
  [store]:'fc6f84328fdcd9aab1b101045add079ec8ba75f66341c4c23a5636f7bf84f65f',
};

function edits(parent){
  function replace(path,from,to){
    const parts=parent[path].split(from);
    check(parts.length===2,'WALLET_V4_REVIEW_DIFF');
    parent[path]=parts.join(to);
  }

  // The launcher's current reader requires a provisioned database. Follow
  // that same rule in the commissioned writer: absence never means a brand
  // new installation. Preserve the SDK's explicit provisioning function.
  replace(source,'(readOnlyStore?openProductPairSessionV4CurrentStore:openProductPairSessionV4Store)(e.storage)',
    'readOnlyStore?openProductPairSessionV4CurrentStore(e.storage):openProductPairSessionV4Store(e.storage,true)');
  replace(store,'export function openProductPairSessionV4Store({path,namespace}){',
    'export function openProductPairSessionV4Store({path,namespace},existingOnly=false){');
  replace(store,' try{fd=openSync(path,F.O_RDWR|F.O_CREAT',
    ' if(existingOnly)fd=openSync(path,F.O_RDWR|F.O_NOFOLLOW|F.O_NONBLOCK);\n else try{fd=openSync(path,F.O_RDWR|F.O_CREAT');
  replace(store,"fail('PAIR_V4_SCHEMA');db.exec('PRAGMA foreign_keys=ON;",
    "fail('PAIR_V4_SCHEMA');identity();if(existingOnly&&db.prepare('SELECT schema_version FROM issuer_v4_meta WHERE namespace=?').get(namespace)?.schema_version!==4)fail('PAIR_V4_CURRENT_NAMESPACE');db.exec('PRAGMA foreign_keys=ON;");
  replace(store,"db.exec(readFileSync(new URL('./product-pair-session-v4-schema.sql',",
    "if(!existingOnly){db.exec(readFileSync(new URL('./product-pair-session-v4-schema.sql',");
  replace(store,"VALUES(?,4,0)').run(namespace);identity();",
    "VALUES(?,4,0)').run(namespace);}identity();");

  // Resolve the untrusted locator in one SQLite snapshot. No writes or
  // clock advance until the independently held device proof is verified.
  replace(store,'  consumeHTTPNonce({actor,',[
    '  walletSessionLocator(binding,at){',
    "   identity();if(unknown)fail('PAIR_V4_UNKNOWN_RECOVER_ONLY');",
    '   const row=get("SELECT s.original session,p.original registration,s.actor_digest actor FROM issuer_v4_sessions s JOIN issuer_v4_pairs p ON s.namespace=p.namespace AND s.registration_id=p.registration_id AND s.actor_digest=p.actor_digest JOIN issuer_v4_meta m ON m.namespace=s.namespace WHERE s.namespace=? AND s.session_binding=? AND s.status=\'ACTIVE\' AND p.status=\'ACTIVE\' AND s.expires_ms>? AND p.expires_ms>? AND m.clock_floor_ms<=?",namespace,hex(binding),instant(at),at,at);',
    "   identity();if(!row)fail('WALLET_V4_INACTIVE');return Object.freeze({...row});",
    '  },',
    '  consumeHTTPNonce({actor,'
  ].join('\n'));

  replace(source,'class OriginalPairIssuerOwnerV4 {',[
    'const walletResources=new WeakMap();',
    'export function assertOriginalWalletV4Resources(owner,resources){',
    " if(!owners.has(owner)||walletResources.get(owner)!==resources)fail('WALLET_V4_OWNER_REQUIRED');",
    '}',
    'class OriginalPairIssuerOwnerV4 {'
  ].join('\n'));
  replace(source,'constructor(kernel){this.#kernel=kernel;owners.add(this);Object.freeze(this);}',[
    'constructor(kernel,resources){this.#kernel=kernel;owners.add(this);walletResources.set(this,resources);Object.freeze(this);}',
    " async walletRequest(reference,request,response){const route=await import('./wallet-v4-route.mjs');return route.walletRoute(this,walletResources.get(this),reference,request,response);}"
  ].join('\n'));
  replace(source,'new OriginalPairIssuerOwnerV4(kernel)','new OriginalPairIssuerOwnerV4(kernel,opened.owner)');

  // The daemon retains one startup reference. It never accepts a provider
  // from the wire, or a replacement on a later request.
  replace(daemon,'const refs=new WeakMap(),PATHS=new Set([',
    "const WALLET=new Set(['/v4/product-sessions/current','/v4/product-sessions/revoke']);\n"+
    'const walletStartup=new WeakMap();\nconst refs=new WeakMap(),PATHS=new Set([...WALLET,');
  replace(daemon,'return this.#handler(req,res);',
    'if(WALLET.has(req.url))return this.#owner.walletRequest(walletStartup.get(this),req,res);return this.#handler(req,res);');
  parent[daemon]+=[
    '',
    'export function retainOriginalWalletV4Startup(ref,current,registry){',
    ' const owner=lifetime(ref);',
    " if(walletStartup.has(owner)||owner.status().retired)fail('WALLET_V4_ALREADY_SELECTED');",
    ' const enabled=pairV4Digest(canonicalJSON(registry))===\'3a14a20e835778b1baa690367256d5dff0a6457df20571a1a6042845a7dfed68\';',
    ' if(current!==null)originalDeviceV4ServerCurrentHostOptions(current);',
    ' walletStartup.set(owner,enabled?current:null);',
    '}',
    "import {canonicalJSON} from './canonical.js';",
    "import {pairV4Digest} from './product-pair-session-v4-store.js';",
    "import {originalDeviceV4ServerCurrentHostOptions} from '../scripts/original-device-v4-server-current-launcher.mjs';",
    ''
  ].join('\n');
  replace(service,'import {openOriginalProductPairSessionV4Daemon,',
    'import {retainOriginalWalletV4Startup,openOriginalProductPairSessionV4Daemon,');
  replace(service,'const originalPairSessionV4Startup=',
    'retainOriginalWalletV4Startup(originalPairSessionV4,originalServerDeviceCurrent,productRegistry);\n'+
    'const originalPairSessionV4Startup=');

  // Preserve the established header ceiling for other routes. Only the two
  // Wallet routes use the SDK's 256 KiB total budget before individual checks.
  replace(host,'    const server=createServer(listener);',[
    '    const server=this.#deviceCurrent?createServer({maxHeaderSize:262144},listener):createServer(listener);'
  ].join('\n'));
  replace(host,'    const listener=(request,response)=>{',[
    '    const listener=(request,response)=>{',
    "      const wallet=request.url==='/v4/product-sessions/current'||request.url==='/v4/product-sessions/revoke';",
    "      if(this.#deviceCurrent&&!wallet&&(request.rawHeaders.length>=4000||Buffer.byteLength(request.url)+request.rawHeaders.reduce((n,s)=>n+Buffer.byteLength(s)+2,2)>=originalHeaderBudget)){",
    "        response.writeHead(431,{'connection':'close','cache-control':'no-store'});response.end();return;",
    '      }'
  ].join('\n'));
  parent[host]+="\nimport {maxHeaderSize as originalHeaderBudget} from 'node:http';\n";
  parent[route]=file(fileURLToPath(new URL('./wallet-v4-route.mjs',import.meta.url))).toString();
  return parent;
}

export const reviewed='7ebf78c9a567c62448c1aea5916ee53f410c2b1d5fe8acb8bf8b7a0f61c63841';
export async function prepare(root,out){
  const ctx=await verifiedWalletReview(root);
  const dir=dirname(out),st=lstatSync(dir);
  check(resolve(out)===out&&realpathSync(dir)===dir&&process.getuid()>0&&st.uid===process.getuid()&&
    st.isDirectory()&&(st.mode&0o7777)===0o700&&!out.startsWith(resolve(root)+'/'),'WALLET_V4_DIRECTORY');
  const pre={};
  for (const [key,sum] of Object.entries(parents)){
    const bytes=file(join(ctx.sdk,key));check(sha(bytes)===sum,'WALLET_V4_BASE');pre[key]=bytes.toString();
  }
  const diff=edits(pre);
  const sdk=join(out,'packages/wallet-auth');
  mkdirSync(out,{mode:0o700});
  cpSync(ctx.sdk,sdk,{recursive:true,errorOnExist:true,force:false,
    filter:p=>!Object.keys(diff).some(k=>p===join(ctx.sdk,k))});
  const write=(p,data)=>{mkdirSync(dirname(p),{recursive:true,mode:0o700});writeFileSync(p,data,{mode:0o600,flag:'wx'});};
  const changes={};
  for(const [key,text] of Object.entries(diff)){
    write(join(sdk,key),text);
    changes[key]={from:parents[key]??null,to:sha(file(join(sdk,key)))};
  }
  write(join(out,adapter),file(join(root,adapter)));
  for(const kind of ['current','root']){
    const rel='apps/wallet-desktop/native/original-source-'+kind+'-dirfd.node';
    write(join(out,rel),file(join(root,rel)));
  }
  const stamp=inventory(sdk);
  await verifiedWalletReview(root);
  check(stamp.count===10428 && stamp.digest===reviewed,'WALLET_V4_UNREVIEWED_OUTPUT');
  const report={input:ctx.inputs.stamp,stamp,adapter:sha(file(join(out,adapter))),changes,
    admitted:false,managementEnabled:false,transactionAuthorized:false};
  write(join(out,'UNADMITTED.json'),ctx.canonical(report));
  return report;
}
if(import.meta.main){
  check(process.argv.length===4&&process.execArgv.includes('--no-addons'),'WALLET_V4_USAGE');
  console.log(JSON.stringify(await prepare(process.argv[2],process.argv[3])));
}
