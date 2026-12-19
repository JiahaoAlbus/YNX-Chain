// Only the public review is sent. The renderer never supplies identity terms,
// file names, service endpoints or proof/approval values.
export function mountWalletClientIntake({doc,api,security}) {
  const el=id=>doc.getElementById('client-'+id);
  const start=el('inbox-start'),stop=el('inbox-stop');
  const panel=el('enrollment'),inspect=el('inspect'),action=el('action'),
    status=el('state'),facts=el('details'),notice=el('notice'),save=el('review'),setup=el('key-start'),read=el('key-read');
  const prove=el('proof-create'),checkProof=el('proof-read'),saveProof=el('proof-save');
  const compare=el('compare');
  const secondary=[start,stop,save,compare,setup,read,prove,checkProof,saveProof];
  function extra(node,show){if(node){node.disabled=node.hidden=!show;}}
  const t=(zh,en)=>doc.documentElement.lang.startsWith('zh')?zh:en;
  let epoch=0,view=null,phase='',busy=false;
  function invalidate(){
    for(const node of secondary)extra(node,false);
    ++epoch;view=null;phase='';busy=false;facts.replaceChildren();
    notice.textContent='';status.textContent='';action.hidden=true;action.disabled=true;inspect.disabled=false;
  }
  function describe(){
    for(const node of secondary)extra(node,false);
    action.hidden=true;action.disabled=true;inspect.disabled=busy;
    facts.replaceChildren();notice.textContent='';
    if(busy){status.textContent=t('正在核对原申请…','Checking the original request…');return;}
    if(phase==='locked'){
      status.textContent=t('请先解锁并选择账户。','Unlock and select an account first.');return;
    }
    if(phase==='no-keys'){
      status.textContent=t('请先在「双钥安全」中创建或恢复原双钥并独立备份。','Use Dual-key security to create or restore and back up the original key pair.');return;
    }
    if(phase==='save-failed'){
      status.textContent=t('文件未确认。请保留已有文件，核对本机申请后选择新的私有位置。','Save not verified. Keep the existing file, review the request and choose a new private location.');return;
    }
    if(phase==='compare-failed'){
      status.textContent=t('文件与本机原申请不一致或无法读取。请核对账户、设备和所选文件。原记录已保留。',
        'File unreadable or different from this device’s original request. Check the account, device and file. No records changed.');return;
    }
    if(phase==='proof-failed'){
      status.textContent=t('没有取得可核对的证明。请刷新原申请。若已开始系统确认，只能查询原结果。',
        'No verified proof available. Refresh the request. Once system confirmation starts, only check the original result.');return;
    }
    if(phase==='key-failed'){
      status.textContent=t('未能核对本机确认密钥。先检查设备登记和本机许可。若已开始设置，只核对原密钥。','Device key not verified. Check enrollment and this Mac’s permit. After setup starts, check the original key only.');return;
    }
    if(phase==='failed'){
      status.textContent=t('无法核对原申请。请检查账户和本机收件服务，再查询记录。不要重复提交。',
        'Request not verified. Check the account and the local inbox, then look up the original. Do not resubmit.');return;
    }
    if(!view)return;
    for(const [name,text] of [[t('账户','Account'),view.address],[t('网络','Network'),'YNX Testnet · 6423'],
      [t('申请编号','Request ID'),view.operationId],[t('双钥摘要','Public fingerprint'),view.binding],
      ...(view.publicFile?[[t('保存文件摘要','Saved file hash'),view.publicFile]]:[]),
      ...(view.proofSHA256?[[t('本机密钥证明摘要','Device proof fingerprint'),view.proofSHA256]]:[]),
      ...(view.confirmationSHA256?[[t('本机确认公钥摘要','Confirmation key fingerprint'),view.confirmationSHA256]]:[])]){
      const title=doc.createElement('dt'),value=doc.createElement('dd');
      title.textContent=name;value.dir='ltr';value.textContent=text;
      facts.append(title,value);
    }
    status.textContent=({
      ready:view.available?t('请核对以上资料，确认后才会发送。','Review the details above before sending.'):
        t('本机收件服务未启动。未发送申请。','Local inbox unavailable. Nothing was sent.'),
      received:t('已核对本机收件记录。尚未完成设备登记。','Original receipt verified. Device registration is still pending.'),
      'previously-received':t('先前已收件。当前查询失败，登记状态未知。','Previously received. Lookup failed. Registration status unknown.'),
      unknown:t('收件结果未知。只查询原编号，不要再次发送。','Receipt unknown. Check this ID only. Do not resend.')
    })[view.status];
    if(view.publicFile)status.textContent=t('已保存并重新核对公开申请及收件凭据。尚未取得身份或转账许可。','Public request saved and checked against the original receipt. No identity or transfer permission granted.');
    const received=['received','previously-received'].includes(view.status);
    extra(save,received);extra(compare,received);extra(read,view.canInspectKey===true);
    extra(setup,view.canInspectKey===true&&!view.confirmationSHA256&&!view.keyAttempted);
    if(view.isolated===false&&view.canInspectKey===true&&view.confirmationSHA256){
      extra(prove,view.canProve===true&&!view.proofSHA256&&!view.proofPending);
      extra(checkProof,view.proofPending===true||!!view.proofSHA256);
      extra(saveProof,!!view.proofSHA256);
      if(view.proofPending)status.textContent=t('本机证明结果未知。请核对原设备证明，不能重新发起。',
        'Device proof outcome unknown. Check the original proof only.');
      if(view.proofSHA256)status.textContent=view.proofExported?
        t('已保存并核对原设备证明。仅交给审核此申请的人员。','Original proof saved and checked. Share it only with the reviewer of this request.'):
        t('已核对设备持钥证明。仍需完成登记，尚未取得转账权限。','Device key proof verified. Enrollment and transfer permission are still pending.');
    }
    if(view.compared&&view.publicFile)status.textContent=t(
      '文件与本机原申请和收件记录一致。仅在本机核对，没有发送资料或更改权限。',
      'File matches this Mac’s original request and receipt. Checked locally. Nothing sent and no permissions changed.');
    const send=view.status==='ready';
    notice.textContent=send?t('仅将此地址、两把公钥和本机申请标识交给本机收件服务。不发送私钥、助记词或口令。',
        'Only the address, both public keys and device request identifiers go to the local inbox. No private key, recovery phrase or password is sent.'):
      t('收件记录不能用于登录、签名或转账。','Receipt does not enable sign-in, signing or transfers.');
    if(received){
      notice.textContent+=' '+t('文件包含地址、设备编号和公钥，只交给核实过的审核人。','The file includes your address, device ID and public keys. Share only with your verified reviewer.');
      if(view.isolated)notice.textContent+=' '+t('仅限本机演练，不能转为正式登记。','Local rehearsal only. Cannot be used for enrollment.');
      if(!view.isolated&&view.canProve===true)notice.textContent+=' '+t(
        '请先保存带有本机确认公钥的申请，等待审核人发来核对码，再在这台 Mac 上确认。',
        'Save the request with this Mac’s confirmation key. Wait for the reviewer’s fingerprint before confirming on this Mac.');
      if(view.keyAttempted&&!view.confirmationSHA256)notice.textContent+=' '+t('本机确认密钥状态未知，请先核对原密钥。','Setup outcome unknown. Check the original key.');
    }
    if(view.isolated===true){
      extra(start,!view.available&&view.canStartInbox===true);
      extra(stop,view.available&&view.ownsInbox===true);
      if(view.canStartInbox===true||view.ownsInbox===true)notice.textContent+=' '+t(
        '只在这台 Mac 上演练。开启收件不会自动发送。锁定或退出钱包后收件会停止，已存申请会保留。',
        'Local test only. Starting the inbox sends nothing. Locking or quitting stops it and keeps the original request.');
    }
    action.textContent=send?t('确认发送公开申请','Send public request'):t('查询原申请','Look up original request');
    action.hidden=!view.available;action.disabled=!view.available;
  }
  async function run(verb){
    if(busy||!panel.open)return;
    const before=security(),op=view?.operationId;
    if(!before?.account||before.locked){invalidate();phase='locked';describe();return;}
    if(verb!=='inspect'&&(!op||before.account!==view.account||
       (['submit','lookup'].includes(verb)&&!view.available)))return;
    const ticket=++epoch;
    busy=true;view=null;phase='';describe();
    try{
      const result=await api.deviceApplication(verb,verb==='inspect'?undefined:op);
      if(ticket!==epoch)return;
      const now=security(),row=result?.value;
      if(!panel.open||now?.locked||before.account!==now?.account||before.revision!==now?.revision){invalidate();return;}
      if(!result?.ok||row?.account!==before.account||(verb!=='inspect'&&row.operationId!==op)||
         row.authorized!==false||row.registered!==false||!['ready','unknown','received','previously-received'].includes(row.status)){
        phase=[result?.error?.code,result?.error?.data?.code].includes('PASSWORD_VAULT_PQ_ORIGINAL_REQUIRED')?'no-keys':'failed';
      }else view=row;
    }catch{if(ticket===epoch)phase='failed';}
    finally{
      if(ticket===epoch){
        if(phase==='failed'&&(verb==='export'||verb==='proof-export'))phase='save-failed';
        if(phase==='failed'&&verb==='compare')phase='compare-failed';
        if(phase==='failed'&&verb.startsWith('proof-'))phase='proof-failed';
        if(phase==='failed'&&verb.startsWith('confirmation-'))phase='key-failed';
        busy=false;describe();
      }
    }
  }
  panel.addEventListener('toggle',()=>{if(!panel.open)invalidate();});
  inspect.addEventListener('click',()=>void run('inspect'));
  action.addEventListener('click',()=>{if(!action.disabled&&!action.hidden&&view)void run(view.status==='ready'?'submit':'lookup');});
  for(const [node,verb] of [[start,'start-inbox'],[stop,'stop-inbox'],[save,'export'],[compare,'compare'],[setup,'confirmation-create'],[read,'confirmation-read'],
    [prove,'proof-create'],[checkProof,'proof-read'],[saveProof,'proof-export']])
    node?.addEventListener('click',()=>{if(!node.disabled&&!node.hidden&&view)void run(verb);});
  return Object.freeze({invalidate,relabel:describe});
}
