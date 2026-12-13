// Entry point for the independent custodian's process only. No CLI, secret
// inputs, command execution, key generation, enrollment or approval provider.
import {createServer} from 'node:net';
import {lstatSync} from 'node:fs';
import {createPublicKey,webcrypto} from 'node:crypto';
import {endpoint,assertOwner,readFrame} from './transport.mjs';
import {ledger} from './ledger.mjs';
import {context,administrative,bindPlan,validatePlan,request,checkOriginal} from './original.mjs';
import {check,sha} from '../../commissioning/stage.mjs';
import {publisherDomain} from '../protocol.mjs';

export function checkHandle(handle){
  check(handle instanceof CryptoKey&&handle.type==='private'&&!handle.extractable&&
    handle.algorithm.name==='Ed25519'&&handle.usages.length===1&&handle.usages[0]==='sign','ISSUER_CUSTODY_HANDLE');
}

// Pin the public half before opening the socket or consuming an operation.
// A non-exportable handle for another key must never burn the original claim.
export async function issuerPublicKey(handle){
  checkHandle(handle);
  const publicHandle=await webcrypto.subtle.getPublicKey(handle,['verify']);
  return createPublicKey({key:Buffer.from(await webcrypto.subtle.exportKey('spki',publicHandle)),
    format:'der',type:'spki'}).export({type:'spki',format:'pem'});
}
export async function matchIssuerKey(handle,root){
  check(await issuerPublicKey(handle)===root.publicKey,'ISSUER_CUSTODY_KEY_MISMATCH');
}

async function handleRequest(ctx,db,policy,root,current,handle,input){
  ctx.exact(input,['operationId','reviewDigest','adminDigest','phase','requestDigest','action','readback']);
  const {operationId,reviewDigest,phase,requestDigest,action,readback}=input;
  const s=policy.selection;
  check(input.adminDigest===sha(ctx.canonical(policy))&&operationId===s.operationId&&reviewDigest===s.reviewDigest&&
    ['receipt','role'].includes(phase)&&['lookup-original','sign-once'].includes(action),'ISSUER_DEVICE_BINDING');
  const respond=op=>{
    current();
    const row=op[phase];
    check(!op.withdrawn&&op.adminDigest===input.adminDigest&&row?.requestDigest===requestDigest,'ISSUER_UNKNOWN');
    if(row.original)checkOriginal(ctx,op,root,phase,row.original);
    return {operationId,reviewDigest,phase,requestDigest,original:row.original};
  };
  if(action==='lookup-original')return readDeviceOriginal(ctx,db,policy,root,current,input);
  checkHandle(handle);
  const getMessage=op=>{
    current();
    const message=request(ctx,op,root,policy,readback,phase,Date.now());
    check(sha(message)===requestDigest,'ISSUER_DEVICE_REQUEST');
    return message;
  };
  getMessage(db.read(operationId));
  db.claim(operationId,phase,requestDigest,getMessage,sha(ctx.canonical(readback)));
  const message=getMessage(db.read(operationId));
  // Consume the one durable claim even on provider error or process exit.
  // This host does not retry a loss inside the cryptographic provider.
  const bytes=await webcrypto.subtle.sign('Ed25519',handle,message);
  const signature=Buffer.from(bytes).toString('base64url');
  const domain=phase==='receipt'?ctx.enrollment.ORIGINAL_WALLET_SERVICE_ROLE_RECEIPT_DOMAIN:publisherDomain;
  const body=ctx.parse(message.subarray(Buffer.byteLength(domain)));
  const original=phase==='receipt'?{body,signature}:{...body,signature};
  const recorded=db.record(operationId,phase,requestDigest,original,op=>{
    checkOriginal(ctx,op,root,phase,original);
  });
  getMessage(recorded);
  return respond(recorded);
}

// The same lookup is used by the live device and by the cold history
// host. This path never takes a signing handle or calls claim/record.
export function readDeviceOriginal(ctx,db,policy,root,current,input){
  ctx.exact(input,['operationId','reviewDigest','adminDigest','phase','requestDigest','action','readback']);
  const {operationId,reviewDigest,adminDigest,phase,requestDigest,action,readback}=input;
  check(action==='lookup-original'&&readback===null,'ISSUER_NO_RESUBMISSION');
  current();
  const s=policy.selection;
  check(adminDigest===sha(ctx.canonical(policy))&&operationId===s.operationId&&reviewDigest===s.reviewDigest&&
    ['receipt','role'].includes(phase)&&typeof requestDigest==='string'&&/^[a-f0-9]{64}$/.test(requestDigest),
    'ISSUER_DEVICE_BINDING');
  const op=db.read(operationId);
  validatePlan(ctx,policy,root,op.review,policy.ledger);
  check(!op.withdrawn&&op.adminDigest===adminDigest&&ctx.canonical(s)===ctx.canonical(op.selection)&&
    op[phase]?.requestDigest===requestDigest&&op.plannedAt<=op.confirmedAt&&op.confirmedAt<op.review.issuedAt,
    'ISSUER_UNKNOWN');
  // A role depends on the original verified receipt, never a non-empty flag.
  if(phase==='role'){
    check(op.receipt?.original&&op.receipt.recordedAt<op.review.expiresAt,'ISSUER_RECEIPT_REQUIRED');
    checkOriginal(ctx,op,root,'receipt',op.receipt.original);
  }
  const original=op[phase].original;
  if(original!==null)checkOriginal(ctx,op,root,phase,original);
  current();
  check(ctx.canonical(db.read(operationId))===ctx.canonical(op),'ISSUER_DEVICE_CHANGED');
  current();
  return {operationId,reviewDigest,phase,requestDigest,original};
}

// One planned operation per selected host. A restart can only reopen the same
// device journal. A lost device journal requires operator recovery.
export function servePublisherDevice(options){return serve(options,false);}
export function servePublisherHistory(options){return serve(options,true);}
async function serve({stage,path,adminPath,adminDigest,devicePath,deviceDigest,
  rootPath,planPath,planDigest,handle,reopen,assertCustody},history){
  check(process.getuid()===0&&process.umask()===0o117&&typeof reopen==='boolean','ISSUER_CUSTODIAN_PROCESS');
  if(assertCustody!==undefined)assertCustody();
  assertOwner();
  check(!lstatSync(endpoint,{throwIfNoEntry:false}),'ISSUER_DEVICE_IN_USE');
  if(history)check(reopen&&handle===undefined,'ISSUER_LOOKUP_ONLY');
  else checkHandle(handle);
  const ctx=await context(stage);
  const db=ledger(path,history);
  let admin,device,server,closing=false,active=false;
  const cleanup=()=>{try{device?.close();}finally{try{admin?.close();}finally{db.close();}}};
  try{
    admin=administrative(ctx,adminPath,adminDigest);
    device=administrative(ctx,devicePath,deviceDigest);
    const authorization=device.value;
    ctx.exact(authorization,['version','purpose','adminDigest','ledger']);
    check(authorization.version===1&&authorization.purpose==='ynx-wallet-publisher-independent-custody/v1'&&
      authorization.adminDigest===adminDigest&&ctx.canonical(authorization.ledger)===ctx.canonical(db.id),'ISSUER_DEVICE_PIN');
    const policy=admin.value;
    check(policy.ledger.path!==db.id.path,'ISSUER_SEPARATION');
    const {operationId,rootDigest}=policy.selection;
    const root=ctx.parse(ctx.read(rootPath,rootDigest)),plan=ctx.parse(ctx.read(planPath,planDigest));
    if(!history)await matchIssuerKey(handle,root);
    let floor=Date.now();
    const current=()=>{
      const now=Date.now();check(!closing&&now>=floor,'ISSUER_DEVICE_INACTIVE');floor=now;
      db.current();admin.current();device.current();ctx.read(rootPath,rootDigest);ctx.read(planPath,planDigest);
      if(assertCustody!==undefined)assertCustody();
    };
    if(reopen){
      validatePlan(ctx,policy,root,plan,policy.ledger);
      const row=db.read(operationId);
      check(!row.withdrawn&&row.adminDigest===adminDigest&&ctx.canonical(row.review)===ctx.canonical(plan),'ISSUER_DEVICE_REOPEN');
    }else bindPlan(ctx,db,policy,root,plan,current);
    current();
    server=createServer(socket=>{
      if(active||closing){socket.destroy();return;}
      active=true;
      const timer=setTimeout(()=>socket.destroy(),5000);
      readFrame(ctx,socket).then(input=>{
        check(!socket.destroyed,'ISSUER_CLIENT_GONE');
        if(history)return readDeviceOriginal(ctx,db,policy,root,current,input);
        return handleRequest(ctx,db,policy,root,current,handle,input);
      }).then(result=>{
        current();socket.end(ctx.canonical(result)+'\n');
      }).catch(()=>socket.destroy()).finally(()=>{clearTimeout(timer);active=false;});
    });
    server.maxConnections=2;
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(endpoint,resolve);});
    const socket=lstatSync(endpoint);
    check(socket.isSocket()&&socket.uid===0&&(socket.mode&0o7777)===0o660,'ISSUER_SOCKET');
    return Object.freeze({operationId,close:async()=>{
      check(!active&&!closing,'ISSUER_DEVICE_BUSY');closing=true;
      await new Promise(resolve=>server.close(resolve));cleanup();
    }});
  }catch(e){closing=true;if(server?.listening)server.close();cleanup();throw e;}
}
