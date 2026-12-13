import {dirname,join,resolve} from 'node:path';
import {lstatSync,mkdirSync,writeFileSync,realpathSync} from 'node:fs';
import {verifiedStage,sha,check} from '../commissioning/stage.mjs';
import {preparePublisher} from './protocol.mjs';

function adminPath(path){
  for(let p=dirname(path);;p=dirname(p)){
    const s=lstatSync(p);
    check(s.isDirectory()&&s.uid===0&&!(s.mode&0o022),'PUBLISHER_OPERATOR_PARENT');
    if(p==='/')break;
  }
  const s=lstatSync(path);
  check(s.isFile()&&s.uid===0&&[0o400,0o444,0o600].includes(s.mode&0o7777)&&
    s.size>0&&s.size<=8192,'PUBLISHER_OPERATOR');
}

async function run(){
  const [stage,mode,destination,original,digest,rootPath,readbackPath,readbackDigest,rolePath,roleDigest]=process.argv.slice(2);
  check(process.argv.length===(mode==='verify'?12:10)&&['receipt-request','role-request','verify'].includes(mode),
    'PUBLISHER_USAGE');
  const out=resolve(destination),parent=dirname(out),p=lstatSync(parent);
  check(p.isDirectory()&&p.uid===process.getuid()&&!(p.mode&0o077)&&realpathSync(parent)===parent,'PUBLISHER_PARENT');
  const ctx=await verifiedStage(stage);
  ctx.enrollment=await ctx.load('src/original-wallet-service-role-enrollment-state.js');
  ctx.admission=await ctx.load('src/original-wallet-service-admission.js');
  const {readOriginalOperationProtectedSource:read}=await ctx.load('src/original-operation-protected-startup.js');
  const {holdFile,ref}=await ctx.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const {canonical}=ctx;
  function parse(raw){
    const value=JSON.parse(raw.toString('utf8'),(key,v)=>{check(key!=='__proto__','PUBLISHER_INPUT');return v;});
    check(Buffer.from(canonical(value)).equals(raw),'PUBLISHER_CANONICAL');
    return value;
  }
  adminPath(original);
  const pin=ref(original);
  check(pin.sha256===digest,'PUBLISHER_OPERATOR_DIGEST');
  const operator=holdFile(pin,{publicOriginal:true,max:8192});
  let review;
  try{
    const selection=parse(operator.bytes);
    const {rootDigest}=selection;
    const root=parse(read(rootPath,rootDigest)),readback=parse(read(readbackPath,readbackDigest));
    const source=mode==='verify'?{rootPath,rootDigest,rolePath,roleDigest}:null;
    let last=Date.now();
    function checked(){
      const now=Date.now();
      check(now>=last,'PUBLISHER_CLOCK');last=now;
      const result=preparePublisher(ctx,readback,root,selection,mode,now,source);
      read(rootPath,rootDigest);
      read(readbackPath,readbackDigest);
      adminPath(original);
      operator.current();
      check(Date.now()>=now&&Date.now()<selection.roleExpiresAt&&
        (mode!=='receipt-request'||Date.now()<readback.operations[0].review.expiresAt),'PUBLISHER_WINDOW');
      return result;
    }
    const {message,roleSource}=checked();
    mkdirSync(out,{mode:0o700});
    if(message)writeFileSync(join(out,'request.bytes'),message,{flag:'wx',mode:0o600});
    checked();
    review={version:1,mode,inputs:ctx.inputs,operatorDigest:digest,readbackDigest,reviewDigest:selection.reviewDigest,
      requestDigest:message?sha(message):null,roleSource:roleSource??null,
      validUntilExclusive:mode==='receipt-request'?Math.min(selection.roleExpiresAt,readback.operations[0].review.expiresAt):selection.roleExpiresAt,
      latestVerified:false,instanceSelected:false,admitted:false,identityIssued:false};
  }finally{operator.close();}
  // No request is usable unless a matching final review exists.
  const receipt=canonical(review);
  writeFileSync(join(out,'REVIEW.json'),receipt,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({mode,reviewDigest:sha(receipt),requestDigest:review.requestDigest,admitted:false}));
}
try{await run();}catch(error){
  console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(error?.code)?error.code:'PUBLISHER_FAILED',admitted:false}));
  process.exitCode=1;
}
