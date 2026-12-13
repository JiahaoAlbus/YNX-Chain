// The offline entry consumes a single reviewed, canonical public packet.
// No session content, original identity or approval is written to stdout.
import {dirname,join,resolve} from 'node:path';
import {lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {verifiedWalletReview,check,sha} from '../../commissioning/stage.mjs';
import {reviewDATA} from './scope.mjs';

async function run(){
  const [root,path,digest,out]=process.argv.slice(2);
  check(process.argv.length===6&&process.getuid()!==0&&/^[a-f0-9]{64}$/.test(digest)&&
    resolve(path)===path&&resolve(out)===out,'DEVICE_OPERATOR_ARGUMENTS');
  const c=await verifiedWalletReview(root);
  const {ref,holdFile}=await c.load('scripts/runtime-image-commissioning/protected-inputs.mjs');
  const parent=dirname(out),d=lstatSync(parent);
  check(parent===realpathSync(parent)&&d.isDirectory()&&d.uid===process.getuid()&&
    (d.mode&0o7777)===0o700,'DEVICE_PRIVATE_DESTINATION');
  for(let dir=dirname(path);;dir=dirname(dir)){
    const st=lstatSync(dir);
    check(st.isDirectory()&&st.uid===0&&!(st.mode&0o022),'DEVICE_REVIEW_PARENT');
    if(dir==='/')break;
  }
  const st=lstatSync(path);
  check(st.isFile()&&st.uid===0&&st.nlink===1&&st.size>0&&st.size<=4194304,'DEVICE_REVIEW_FILE');
  const pin=ref(path);
  check(pin.sha256===digest,'DEVICE_REVIEW_DIGEST');
  const held=holdFile(pin,{publicOriginal:true,max:4194304});
  let files,first,receipt;
  try{
    const b=held.bytes,input=JSON.parse(b.toString('utf8'));
    check(b.equals(Buffer.from(c.canonical(input))),'DEVICE_REVIEW_CANONICAL');
    const start=Date.now(),mono=performance.now(),v=await reviewDATA(c,input,start);
    const deadline=Math.min(input.registrationWindow.expiresAtMs,input.terms.expiresAtMs);
    let floor=start;
    const clock=()=>{
      const now=Date.now(),elapsed=performance.now()-mono;
      check(now>=floor&&elapsed>=0,'DEVICE_REVIEW_CLOCK');
      floor=now;
      const effective=Math.max(now,Math.ceil(start+elapsed));
      check(effective<deadline,'DEVICE_REVIEW_EXPIRED');
      return effective;
    };
    const fresh=async()=>{
      held.current();
      const recheck=await reviewDATA(c,input,clock());
      check(c.canonical(v.review)===c.canonical(recheck.review),'DEVICE_REVIEW_CHANGED');
      held.current();clock();
    };
    await fresh();
    const data=v.bytes?{'request.bytes':v.bytes,'unsigned-body.json':v.bodyRaw}:
      v.device?{'device.candidate.json':c.canonical(v.device)}:{};
    if(v.routes)data['routes.candidate.json']=c.canonical(v.routes);
    data['review.json']=c.canonical(v.review);
    mkdirSync(out,{mode:0o700});
    files={};
    for(const [name,bytes]of Object.entries(data)){
      writeFileSync(join(out,name),bytes,{mode:0o600,flag:'wx'});files[name]=sha(bytes);
    }
    await fresh();
    receipt={mode:input.mode,reviewedInput:digest,sdkDigest:c.inputs.stamp.digest,files,
      authorized:false,issued:false,installed:false,current:false};
  }catch(cause){first={cause};}
  try{held.close();}catch(cause){first??={cause};}
  if(first)throw first.cause;
  process.stdout.write(JSON.stringify(receipt)+'\n');
}
run().catch(error=>{
  const code=typeof error?.code==='string'&&/^[A-Z_0-9]+$/.test(error.code)?error.code:'DEVICE_REVIEW_ERROR';
  process.stderr.write(JSON.stringify({code,authorized:false,installed:false})+'\n');process.exitCode=1;
});
