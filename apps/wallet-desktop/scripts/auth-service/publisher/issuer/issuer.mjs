import {context,administrative,validatePlan,validateSelection,bindPlan,request,status,checkOriginal} from './original.mjs';
import {ledger,initialize} from './ledger.mjs';
import {exchange} from './transport.mjs';
import {check,sha} from '../../commissioning/stage.mjs';

async function main([stage,command,path,...args]){
  const ctx=await context(stage);
  if(command==='init'){
    check(args.length===0,'ISSUER_USAGE');
    return initialize(path);
  }
  const db=ledger(path,command==='lookup');
  let admin;
  try{
    if(command==='lookup'){
      check(args.length===4,'ISSUER_USAGE');
      const [id,reviewDigest,rootPath,rootDigest]=args;
      const root=ctx.parse(ctx.read(rootPath,rootDigest));
      const op=db.read(id);
      validateSelection(ctx,op.selection,root,op.review);
      const result=status(ctx,op,root,reviewDigest,Date.now());
      db.current();
      return result;
    }
    if(command==='withdraw'){
      check(args.length===2,'ISSUER_USAGE');
      admin=administrative(ctx,...args);
      const notice=admin.value;
      ctx.exact(notice,['version','purpose','operationId','reviewDigest','adminDigest','ledger']);
      check(notice.version===1&&notice.purpose==='ynx-wallet-publisher-withdraw/v1'&&
        ctx.canonical(notice.ledger)===ctx.canonical(db.id),'ISSUER_WITHDRAW');
      db.withdraw(notice.operationId,args[1],op=>{
        admin.current();
        check(op.adminDigest===notice.adminDigest&&op.selection.reviewDigest===notice.reviewDigest,'ISSUER_WITHDRAW');
      });
      return {operationId:notice.operationId,state:'WITHDRAWN',admitted:false};
    }
    check(['plan','receipt','role','recover-receipt','recover-role'].includes(command)&&args.length===5,'ISSUER_USAGE');
    const [adminPath,adminDigest,rootPath,publicPath,publicDigest]=args;
    admin=administrative(ctx,adminPath,adminDigest);
    const policy=admin.value;
    const {operationId,reviewDigest,rootDigest}=policy.selection;
    const root=ctx.parse(ctx.read(rootPath,rootDigest)),material=ctx.parse(ctx.read(publicPath,publicDigest));
    const activated=Date.now();
    function current(){
      check(Date.now()>=activated,'ISSUER_CLOCK');
      db.current();admin.current();ctx.read(rootPath,rootDigest);ctx.read(publicPath,publicDigest);
      check(ctx.canonical(db.id)===ctx.canonical(policy.ledger),'ISSUER_DATABASE');
    }
    current();
    if(command==='plan'){
      bindPlan(ctx,db,policy,root,material,current);
      return {operationId,reviewDigest,planned:true};
    }
    const op=db.read(operationId);
    validatePlan(ctx,policy,root,op.review,db.id);
    check(op.adminDigest===adminDigest&&!op.withdrawn,'ISSUER_POLICY');
    const recover=command.startsWith('recover-'),phase=command.replace('recover-','');
    const existing=op[phase];
    check(recover?existing:!existing,recover?'ISSUER_NO_CLAIM':'ISSUER_LOOKUP_ONLY');
    const guard=o=>{
      current();
      check(!o.withdrawn&&o.adminDigest===adminDigest,'ISSUER_POLICY');
      if(!recover){
        check(sha(request(ctx,o,root,policy,material,phase,Date.now()))===digest,'ISSUER_CHANGED');
      }else{
        check(o[phase]?.requestDigest===digest&&o[phase]?.readbackDigest===publicDigest,'ISSUER_RECOVERY');
      }
    };
    const digest=recover?existing.requestDigest:sha(request(ctx,op,root,policy,material,phase,Date.now()));
    if(existing?.original){
      guard(op);
      return status(ctx,op,root,reviewDigest,Date.now());
    }
    const result=await exchange(ctx,()=>{
      if(!recover)db.claim(operationId,phase,digest,guard,publicDigest);
      guard(db.read(operationId));
      return {operationId,reviewDigest,adminDigest,phase,requestDigest:digest,
        action:recover?'lookup-original':'sign-once',readback:recover?null:material};
    });
    ctx.exact(result,['operationId','reviewDigest','phase','requestDigest','original']);
    check(result.operationId===operationId&&result.reviewDigest===reviewDigest&&result.phase===phase&&
      result.requestDigest===digest&&result.original,'ISSUER_UNKNOWN');
    const updated=db.record(operationId,phase,digest,result.original,o=>{
      guard(o);checkOriginal(ctx,o,root,phase,result.original);
    });
    current();
    return status(ctx,updated,root,reviewDigest,Date.now());
  }finally{try{admin?.close();}finally{db.close();}}
}
try{
  console.log(JSON.stringify(await main(process.argv.slice(2))));
}catch(e){
  console.error(JSON.stringify({error:/^[A-Z0-9_]+$/.test(e?.code)?e.code:'ISSUER_FAILURE',admitted:false}));
  process.exitCode=1;
}
