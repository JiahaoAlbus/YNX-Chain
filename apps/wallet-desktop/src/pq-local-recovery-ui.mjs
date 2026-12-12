// Local file custody only. Never persist the recovery card in the renderer.
export function mountLocalPair({api,doc=document,getKeyState}){
  const host=doc.getElementById('desktop-pq-tools-slot');
  if(!host||api.localAccountQA!==true)return;
  const element=(tag,id,text)=>{
    const e=doc.createElement(tag);if(id)e.id=id;if(text)e.textContent=text;
    if(tag==='button')e.type='button';return e;
  };
  const t=(zh,en)=>doc.documentElement.lang.startsWith('zh')?zh:en;
  const panel=element('section','local-pair'),heading=element('h3'),hint=element('p');
  const actions=element('div'),status=element('p','pair-status');status.role='status';
  const dialog=element('dialog','pair-dialog'),title=element('h3'),detail=element('p'),warning=element('p');
  const field=element('input','pair-card'),show=element('button','pair-show'),confirm=element('button','pair-confirm'),close=element('button','pair-close');
  field.type='password';field.maxLength=221;field.autocomplete='off';field.spellcheck=false;
  field.setAttribute('autocapitalize','none');field.setAttribute('aria-label','双钥恢复码 / Key recovery code');
  dialog.append(title,detail,field,show,warning,confirm,close);
  panel.append(heading,hint,actions,status,dialog);host.append(panel);
  let epoch=0,review,busy=false,timer;
  const buttons={};
  const clear=()=>{clearTimeout(timer);field.value='';field.type='password';show.hidden=field.hidden=true;review=null;};
  const dismiss=()=>{clear();dialog.close();};
  const matches=s=>{const v=getKeyState();return v.account&&v.account===s.account&&v.revision===s.revision&&!v.locked&&!v.authenticating;};
  function render(){
    heading.textContent=t('备份与恢复双钥','Back up or restore both keys');
    hint.textContent=t('助记词只能恢复账户。请另存双钥加密文件，离线记下恢复码，分开保管。换设备时先恢复原账户，再选“恢复原双钥”。','The recovery phrase alone restores only your account. Save the encrypted file and write down its code separately. On a new device, recover your account first, then choose Restore original keys.');
    buttons.save.textContent=t('导出加密文件','Export encrypted file');
    buttons.check.textContent=t('核对文件与恢复码','Check file and show code');
    buttons.restore.textContent=t('恢复原双钥','Restore original keys');
    for(const button of Object.values(buttons))button.disabled=busy||!matches(getKeyState());
    close.textContent=t('关闭','Close');
    show.textContent=field.type==='password'?t('显示恢复码','Show code'):t('隐藏恢复码','Hide code');
  }
  for(const kind of ['save','check','restore']){
    const button=buttons[kind]=element('button','pair-'+kind);
    actions.append(button);
    button.addEventListener('click',()=>{
      const {account,revision}=getKeyState();
      if(busy||!matches({account,revision}))return;
      clear();review={account,revision,kind};status.textContent='';
      title.textContent=button.textContent;detail.textContent=t('当前账户 ','Selected account ')+account;
      warning.textContent=kind==='restore'?t('输入独立恢复码，再选择原加密文件。仅恢复至空账户密钥槽，不能代替设备登记。','Enter the separate recovery code and choose the original file. Existing keys are never replaced. Device registration is separate.'):
        kind==='save'?t('请选择新文件。读回核对成功后，请单独保存恢复码。','Choose a new file. Save the recovery code separately after verification.'):
        t('只核对当前账户已保存的原文件，不改动钱包。','Check the original file against this account without changing the wallet.');
      field.readOnly=false;field.hidden=show.hidden=kind!=='restore';
      confirm.hidden=false;confirm.textContent=kind==='save'?t('选择保存位置','Choose destination'):t('选择原文件','Choose original file');
      render();dialog.showModal();if(kind==='restore')field.focus();
    });
  }
  show.addEventListener('click',()=>{field.type=field.type==='password'?'text':'password';render();});
  close.addEventListener('click',dismiss);
  dialog.addEventListener('close',()=>{if(!dialog.open)clear();});
  dialog.addEventListener('cancel',clear);
  const hide=()=>{if(dialog.open)dismiss();};
  doc.defaultView.addEventListener('blur',hide);
  doc.addEventListener('visibilitychange',()=>{if(doc.hidden)hide();});
  confirm.addEventListener('click',async()=>{
    if(!review||busy||!matches(review))return;
    const {kind,account,revision}=review,token=epoch;
    const restoring=kind==='restore';
    const input={account,revision};
    if(restoring){
      if(!/^YNX1\.[A-Za-z0-9_-]{1,128}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(field.value.trim())){
        warning.textContent=t('请核对以 YNX1 开头的完整恢复码。','Check the complete recovery code beginning with YNX1.');return;
      }
      input.card=field.value.trim();
    }
    dismiss();busy=true;render();status.textContent=t('正在核对原账户和两把密钥…','Checking the original account and both keys…');
    try{
      const request=api.localPairFile(kind,input);delete input.card;
      const response=await request;
      if(epoch!==token||!matches(input))return;
      const v=response?.value;
      if(response?.ok&&v?.cancelled===true){status.textContent=t('已取消。','Cancelled.');return;}
      if(!response?.ok||v?.account!==account||v?.verified!==true||v?.restored!==restoring||v.signed!==false||v.registered!==false||v.broadcast!==false)throw Error();
      if(restoring){
        status.textContent=t('已保存并读回原双钥。未登记、签名或发送。','Original keys restored and read back. No registration, signing or transfer.');
        return;
      }
      if(typeof v.card!=='string'||!v.card.startsWith('YNX1.'))throw Error();
      status.textContent=t('已核对加密文件。可随时选择原文件重新查看恢复码。','Encrypted file verified. Choose the original file again to view its code.');
      if(!doc.hasFocus()||doc.hidden)return;
      field.value=v.card;field.readOnly=true;field.hidden=show.hidden=false;confirm.hidden=true;
      title.textContent=t('单独保存恢复码','Keep the recovery code separately');
      warning.textContent=t('请勿发给任何人，勿与加密文件放在一起。60 秒后关闭。','Never share this code or store it with the file. Closes after 60 seconds.');
      render();dialog.showModal();timer=setTimeout(dismiss,60000);
    }catch{
      if(token===epoch&&matches(input))status.textContent=restoring?
        t('恢复未确认。请核对账户、文件与恢复码，先查看原准备结果。已有密钥和未决记录均保留。','Restore unconfirmed. Check the original account, file, code and saved preparation. Existing keys and pending records are retained.'):
        t('未能确认备份。请检查原双钥和文件权限。若已写入，请选择核对文件，勿覆盖。','Backup unconfirmed. Check the original keys and file permissions. If a file was saved, check it without replacing it.');
    }finally{delete input.card;busy=false;render();}
  });
  return {render,invalidate(){epoch++;dismiss();status.textContent='';render();}};
}
