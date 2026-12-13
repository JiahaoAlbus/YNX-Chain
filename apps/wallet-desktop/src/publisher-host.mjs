// macOS dedicated operator station. No IPC, command-line or deep link dispatch.
import {mkdtempSync,lstatSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {canonicalJSON} from '../../../packages/wallet-auth/src/canonical.js';
import {selectedOperator,selectedCommand,scheduledSnapshot} from './publisher-enrollment.mjs';

function requireLive(ok){if(!ok)throw Error('PUBLISHER_SESSION_CHANGED');}
export function exportPublicReview(userData,result){
  const s=lstatSync(userData);
  requireLive(s.isDirectory()&&s.uid===process.getuid()&&realpathSync(userData)===userData&&!(s.mode&0o022));
  const dir=mkdtempSync(join(userData,'publisher-public-'));
  const {readback,snapshotDigest,account,vaultId}=result;
  const bytes=canonicalJSON(readback);
  const readbackSHA256=createHash('sha256').update(bytes).digest('hex');
  const options={flag:'wx',mode:0o600};
  writeFileSync(join(dir,'readback.json'),bytes,options);
  writeFileSync(join(dir,'selection.json'),canonicalJSON({account,vaultId,snapshotDigest,readbackSHA256}),options);
  return dir;
}

export async function runPublisherStep({keyAccess,vault,userData,dialog,getWindow},selected,action){
  const host=selectedOperator();
  const window=getWindow();
  requireLive(window?.isFocused()&&canonicalJSON(host)===selected);
  const item=action==='apply'?selectedCommand(host.account):null;
  function assertCurrent(){
    requireLive(getWindow()===window&&!window.isDestroyed()&&canonicalJSON(selectedOperator())===selected);
    if(item)requireLive(canonicalJSON(selectedCommand(host.account))===canonicalJSON(item));
  }
  return keyAccess.run(async lease=>{
    requireLive(host.account===lease.account);
    const before=await vault.originalPublisherEnrollment({action:'read'});
    const request=item?.command??(action==='read'?{action}:
      {action:'prepare-holder',allowCatalogUpgrade:true,snapshotDigest:before.snapshotDigest});
    requireLive(['apply','read','prepare-holder'].includes(action)&&
      (!item||item.command.snapshotDigest===before.snapshotDigest));
    const message={
      'read':'导出当前登记的公开资料？',
      'prepare-holder':'为此专用账户生成服务申请密钥并更新加密保险库？',
      'begin':'保存原登记申请？',
      'receipt':'验证并记录原签发方的决定？'
    }[request.action];
    const detail=['仅限 YNX 隔离测试服务。不会批准转账或发送交易。',host.account,
      '保险库版本 '+before.snapshotDigest,item&&('原申请 '+item.operationId+' · '+item.decision),
      item&&('独立审核资料 '+item.command.operatorDigest),
      action==='prepare-holder'&&'旧客户端可能无法打开更新后的保险库。请确认已有独立备份。']
      .filter(Boolean).join('\n');
    const choice=await keyAccess.withOwnedDialog(()=>dialog.showMessageBox(window,{
      type:'question',buttons:['取消','继续'],defaultId:0,cancelId:0,message,detail}));
    if(choice.response!==1)return null;
    lease.assert();
    const result=await vault.originalPublisherEnrollment(request);
    lease.assert();
    if(request.action==='read')requireLive(result.snapshotDigest===before.snapshotDigest);
    return exportPublicReview(userData,result);
  },{assertCurrent});
}

export function publisherItem(context){
  let selected;
  try{selected=canonicalJSON(selectedOperator());}catch{return null;}
  let busy=false;
  const item=(label,action)=>({label,click:async()=>{
    if(busy)return;
    busy=true;
    try{
      const folder=['scheduled','lookup'].includes(action)?
        await scheduledStep(context,selected,action==='lookup'):await runPublisherStep(context,selected,action);
      if(folder)await context.dialog.showMessageBox({message:'已保存公开资料',detail:folder});
    }catch{
      context.dialog.showErrorBox('未确认登记结果','核对专用账户、解锁状态和原审核资料。先导出原记录核对，勿重复申请。');
    }finally{busy=false;}
  }});
  return {label:'测试服务登记',submenu:[item('导出原登记资料','read'),item('首次准备申请密钥','prepare-holder'),
    item('按预审时间提交首次登记','scheduled'),item('只读核查原登记回执与证书','lookup'),
    item('核对受保护的原申请或回执','apply')]};
}

import {scheduledSelection} from './publisher-enrollment.mjs';
import {openExchange,until} from './publisher-exchange.mjs';
import {inspectSignedOriginal} from './publisher-window.mjs';

async function scheduledStep({keyAccess,vault,userData,dialog,getWindow},selected,lookup){
  const host=selectedOperator(),window=getWindow();
  const source=scheduledSelection(host.account);
  const {selection,plan,review}=source;
  const exchange=openExchange(plan,selection,'publisher');
  const assertCurrent=()=>{
    requireLive(getWindow()===window&&!window.isDestroyed()&&canonicalJSON(selectedOperator())===selected&&
      canonicalJSON(scheduledSelection(host.account))===canonicalJSON(source));
    exchange.current();
  };
  return keyAccess.run(async lease=>{
    requireLive(window.isFocused()&&lease.account===host.account);
    const read=()=>vault.originalPublisherEnrollment({action:'read'});
    const before=await read();
    requireLive(before.account===plan.account&&before.vaultId===plan.vaultId&&
      before.readback.holderPublicKey===plan.holderPublicKey);
    const checkReview=data=>requireLive(data.operations.length===1&&
      canonicalJSON(data.operations[0].review)===canonicalJSON(review));
    const {operationId,issuedAt,expiresAt}=review;
    if(lookup){
      checkReview(before.readback);
      const receipt=exchange.read('receipt');
      if(!receipt)throw Error('PUBLISHER_UNKNOWN');
      const role=exchange.read('role');
      const summary=inspectSignedOriginal(plan,selection,receipt,role);
      lease.assert();
      const path=exportPublicReview(userData,before);
      for(const [name,value] of Object.entries({receipt,role,summary}))if(value!==null)
        writeFileSync(join(path,name+'.json'),canonicalJSON(value),{mode:0o600,flag:'wx'});
      return path;
    }
    // No continuation by creating a second request. Even a pending or
    // expired first operation can only take the original readback path.
    requireLive(!before.readback.rootAnchor&&!before.readback.history.length&&!before.readback.operations.length&&
      host.untilMs>expiresAt&&lease.expiresAtMs>expiresAt&&Date.now()<issuedAt);
    const indexDigest=scheduledSnapshot(source,before);
    const empty=()=>requireLive(['pending','recorded','receipt','role'].every(name=>exchange.read(name)===null));
    empty();
    const choice=await keyAccess.withOwnedDialog(()=>dialog.showMessageBox(window,{
      type:'question',buttons:['取消','按计划提交登记'],defaultId:0,cancelId:0,
      message:'核对隔离测试网服务登记',
      detail:['仅登记服务公钥，不批准交易。请保持窗口开启。',host.account,
        '申请 '+operationId,'根标识 '+plan.root.rootId,'申请摘要 '+selection.reviewDigest,'预审清单 '+indexDigest,
        '开始 '+new Date(issuedAt).toISOString(),'结束 '+new Date(expiresAt).toISOString()].join('\n')}));
    if(choice.response!==1)return null;
    lease.assert();
    requireLive(Date.now()<issuedAt);
    await until(expiresAt,lease.assert,at=>at>=issuedAt?true:null);
    empty();
    const latest=await read();
    lease.assert();
    requireLive(scheduledSnapshot(source,latest)===indexDigest&&Date.now()<expiresAt);
    const operatorDigest=selection.operatorDigest;
    const pending=await vault.originalPublisherEnrollment({action:'begin',operatorDigest,snapshotDigest:before.snapshotDigest});
    checkReview(pending.readback);
    lease.assert();requireLive(Date.now()<expiresAt);
    exchange.publish('pending',pending.readback);
    const receipt=await until(expiresAt,lease.assert,()=>exchange.read('receipt'));
    inspectSignedOriginal(plan,selection,receipt);
    const recorded=await vault.originalPublisherEnrollment({action:'receipt',operatorDigest,receipt,snapshotDigest:pending.snapshotDigest});
    checkReview(recorded.readback);
    requireLive(recorded.readback.history.length===1&&canonicalJSON(recorded.readback.history[0].receipt)===canonicalJSON(receipt));
    lease.assert();
    const out=exportPublicReview(userData,recorded);
    if(receipt.body.decision==='revoked')return out;
    exchange.publish('recorded',recorded.readback);
    const deadline=Math.min(lease.expiresAtMs,selection.roleExpiresAt,Date.now()+15000);
    const role=await until(deadline,lease.assert,()=>exchange.read('role'));
    const summary=inspectSignedOriginal(plan,selection,receipt,role);
    const final=await read();
    lease.assert();requireLive(final.snapshotDigest===recorded.snapshotDigest);
    writeFileSync(join(out,'role.json'),canonicalJSON(role),{mode:0o600,flag:'wx'});
    writeFileSync(join(out,'summary.json'),canonicalJSON(summary),{mode:0o600,flag:'wx'});
    return out;
  },{assertCurrent});
}
