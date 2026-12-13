// macOS dedicated operator station. No IPC, command-line or deep link dispatch.
import {mkdtempSync,lstatSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {canonicalJSON} from '../../../packages/wallet-auth/src/canonical.js';
import {selectedOperator,selectedCommand} from './publisher-enrollment.mjs';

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
      const folder=await runPublisherStep(context,selected,action);
      if(folder)await context.dialog.showMessageBox({message:'已保存公开资料',detail:folder});
    }catch{
      context.dialog.showErrorBox('未确认登记结果','核对专用账户、解锁状态和原审核资料。先导出原记录核对，勿重复申请。');
    }finally{busy=false;}
  }});
  return {label:'测试服务登记',submenu:[item('导出原登记资料','read'),item('首次准备申请密钥','prepare-holder'),
    item('核对受保护的原申请或回执','apply')]};
}
