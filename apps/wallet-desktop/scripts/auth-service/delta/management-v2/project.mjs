// Review-only delta. Never overwrite an admitted graph or a provisioned DB.
import {mkdirSync,lstatSync,realpathSync,writeFileSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {file,sha,check,inventory,verifiedWalletReview} from '../../commissioning/stage.mjs';

const sdkDir='packages/wallet-auth';
const prefix='src/product-pair-session-v4-';
const store=prefix+'store.js',issuer=prefix+'issuer.js',source=prefix+'source.js',types=prefix+'source.d.ts';
const required={
  [issuer]:'26dcfc0c1847c2ba24871cb779c2053b0d5a41a1863de57a3c374fc530038839',
  [types]:'67a387d8648fd7bce1ccf1bd618d3493a198a5404cc9f2b4a505fac5d20be4f5'
};
const original={...required,
  [store]:'fc6f84328fdcd9aab1b101045add079ec8ba75f66341c4c23a5636f7bf84f65f',
  [source]:'2d9f1268bf91f8f1608e72deaf24313b746bb989240d25c9a511efc656304965'};
const gateway={...required,
  [store]:'23a3031ea33b9a54c4e8631d5c842836fcd170de8ba9f89b416cb893a5ac55a0',
  [source]:'e8df60b39148e51d0c59a3c0b909e3c5792ba60788958fd0233682ef78054a5a'};
const supported=new Map([
  ['7ebf78c9a567c62448c1aea5916ee53f410c2b1d5fe8acb8bf8b7a0f61c63841',10428],
  ['12d9920c15df3a4af5c6e8b1c95a5983b63b026844d9e20d1cbfae7781f05807',10430]
]);

function once(text,before,after){
  const parts=text.split(before);
  check(parts.length===2,'WALLET_V4_EDIT');
  return parts.join(after);
}
function snippet(name){return file(fileURLToPath(new URL(name,import.meta.url))).toString('utf8');}

// A second connection to the same DB only, no path accepted from callers.
const readFromIssuer=`
  readWalletRevocationDATA(selection){
    identity();
    const reader=openProductPairSessionV4CurrentStore({path,namespace});
    let out,first;
    try{identity();out=reader.readWalletRevocationDATA(selection);identity();}
    catch(error){first={error};}
    try{reader.close();}catch(error){first??={error};}
    if(first)throw first.error;
    identity();return out;
  },
`;
function render(text){
  const start=text[store].indexOf('const pairRows=all(');
  const end=text[store].indexOf("identity();db.exec('COMMIT')",start);
  check(start>0&&end>start,'WALLET_V4_PROVENANCE');
  const read=once(snippet('store-read.inc'),'/*ISSUE_PROVENANCE*/',text[store].slice(start,end));
  function insertBefore(key,anchor,body){text[key]=once(text[key],anchor,body+anchor);}
  insertBefore(store,'  recover({actor,operation})',readFromIssuer);
  insertBefore(store,'  readDeviceCurrent({actor,',read);
  insertBefore(issuer,'export class ProductPairSessionV4IssuerKernel',[
    "import {parseProductSession} from './product-session-v2.js';",
    "import {productPlatformBinding} from './product-session-registry.js';",
    "import {inspectStoredProductSessionV4IssueOriginalDATA} from './product-session-pq-v4-codec.js';",
    ''
  ].join('\n'));
  insertBefore(issuer,' async recover(raw)',snippet('issuer-read.inc'));
  insertBefore(source,' active(raw){return this.#kernel.active(raw);}',
    ' readWalletRevocationDATA(raw){return this.#kernel.readWalletRevocationDATA(raw);}\n');
  insertBefore(types,'recover(original:string):Promise<unknown>',
    "readWalletRevocationDATA(raw:string):Promise<Readonly<{operationId:string,sessionBinding:string,"+
    "observation:'missing'|'entered'|'matching-committed-record',outcomeUnknown:boolean,"+
    "recoverOnly:true,dataOnly:true,historical:true,authorized:false,managementApproved:false,"+
    "transactionAuthorized:false,retryAuthorized:false,globalRevocation:false,newSession:false,"+
    "sourceAdmission:false,nativeAdmission:false}>>;");
  return text;
}

export async function projectSDK(baseRoot,serviceRoot){
  check(process.execArgv.includes('--no-addons'),'WALLET_V4_NO_ADDONS');
  const c=await verifiedWalletReview(baseRoot);
  const sdk=serviceRoot===undefined?c.sdk:join(resolve(serviceRoot),sdkDir);
  const pins=serviceRoot===undefined?original:gateway;
  check(realpathSync(sdk)===sdk,'WALLET_V4_PATH');
  const stamp=serviceRoot===undefined?c.inputs.stamp:inventory(sdk);
  if(serviceRoot!==undefined)check(supported.get(stamp.digest)===stamp.count,'WALLET_V4_SERVICE_BASE');
  const text={};
  for(const [name,pin] of Object.entries(pins)){
    const bytes=file(join(sdk,name));check(sha(bytes)===pin,'WALLET_V4_INPUT');
    text[name]=bytes.toString('utf8');
  }
  render(text);
  const edits=Object.entries(text).map(([key,value])=>({key,from:pins[key],to:sha(value)}));
  const report={stamp,edits,admitted:false,managementEnabled:false,networkEnabled:false};
  return {sdk,report,leaves:Object.freeze(text)};
}
if(import.meta.main){
  check(process.argv.length>=3&&process.argv.length<=5,'WALLET_V4_USAGE');
  const [, ,base,out,service]=process.argv;
  const {sdk,report,leaves}=await projectSDK(base,service);
  if(out){
    const dir=dirname(out),st=lstatSync(dir);
    check(resolve(out)===out&&realpathSync(dir)===dir&&process.getuid()>0&&st.uid===process.getuid()&&
      st.isDirectory()&&(st.mode&0o7777)===0o700&&![resolve(base),resolve(service??base),sdk]
        .some(root=>out.startsWith(root+'/')),'WALLET_V4_DESTINATION');
    mkdirSync(out,{mode:0o700});
    mkdirSync(join(out,sdkDir,'src'),{recursive:true,mode:0o700});
    for(const [key,value] of Object.entries(leaves))
      writeFileSync(join(out,sdkDir,key),value,{flag:'wx',mode:0o600});
    writeFileSync(join(out,'UNADMITTED.json'),JSON.stringify(report)+'\n',{flag:'wx',mode:0o600});
  }
  console.log(JSON.stringify(report));
}
