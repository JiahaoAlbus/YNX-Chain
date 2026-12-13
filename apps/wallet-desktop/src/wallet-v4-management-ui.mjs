// Device history accessory. Deliberately separate from "stop on this Mac".
// Only a retained request digest crosses to Main. No approval or proof IPC.
export function mountWalletV4Management({root,api,item,row,selected,here,isBusy}){
  const key=row.requestDigest;
  if(row.productId!=='wallet'||row.recordVersion!==3||row.completionResponseRetained!==true||
      typeof key!=='string'||!/^[0-9a-f]{64}$/.test(key)||typeof api?.manageOriginalSession!=='function')return;
  const text=(zh,en)=>root.documentElement?.lang?.startsWith('zh')?zh:en;
  const panel=root.createElement('details'),title=root.createElement('summary');
  title.textContent=text('服务端撤销与本机记录','Server revocation and local record');
  const area=root.createElement('div');
  panel.append(title,area);item.append(panel);
  let epoch=0,running=false;
  const available=()=>here()&&panel.open&&panel.isConnected!==false;
  function draw(v=null,error=false){
    const generation=++epoch;
    area.replaceChildren();
    const add=(tag,label)=>{
      const n=root.createElement(tag);
      n.textContent=label;area.append(n);return n;
    };
    add('p',text('仅处理这次账户读取授权。当前缺少服务端撤销许可，无法提交或确认远端结果。',
      'Only this session’s account access is in scope. Server revocation is unavailable. The remote outcome is unknown.'));
    const status=add('p','');
    status.setAttribute?.('role','status');
    if(v){
      const facts=add('dl','');
      for(const [name,value] of [[text('账户','Account'),v.address],[text('设备','Device'),v.deviceId],
          [text('原申请','Original request'),key],[text('撤销意向编号','Intent ID'),v.operationId],
          [text('原有效期至','Original expiry'),new Date(v.expiresAt).toLocaleString()],
          ...(v.savedAt?[[text('本机保存时间','Saved locally'),new Date(v.savedAt).toLocaleString()]]:[])]){
        const label=root.createElement('dt'),detail=root.createElement('dd');
        label.textContent=name;detail.textContent=value;detail.dir='ltr';if(detail.style)detail.style.overflowWrap='anywhere';
        facts.append(label,detail);
      }
      status.textContent={
        review:text('可在系统确认窗口保存本机意向。不会停用、签名、发送或安排稍后执行。',
          'Save a local note after system confirmation. No access changes, signing, submission or scheduled action.'),
        retained:text('本机已保存撤销意向。未据此发起服务端撤销。','Local intent saved. It has not triggered a server request.'),
        declined:text('已取消保存。','Save cancelled.'),
        'no-record':text('未读到本机意向。仅凭本机记录无法判断远端状态。','No local note found. Server state is unknown.'),
        unavailable:text('当前无法新增本机意向。','A new local note cannot be saved now.')
      }[v.phase];
      if(v.localStopped)add('p',text('本机已停用，远端状态未知。','Stopped on this Mac. Server state unknown.'));
      if(v.expired)add('p',text('原会话有效期已过，仅可查看记录。','The original session expired. History only.'));
      if(v.originalUnresolved)add('p',text('原操作结果仍待核对，不会重试。','Original outcome unresolved. No retry.'));
    }else if(error)status.textContent=text('无法核实本机记录。保留原操作，请先查询，不要重复保存。',
      'Local record unverified. Check the existing record before any further action.');
    function button(action,label){
      const b=add('button',label);b.type='button';
      b.addEventListener('click',async()=>{
        if(running||b.disabled||isBusy()||!available()||generation!==epoch)return;
        running=true;b.disabled=true;
        status.textContent=text('正在核对本机原件…','Checking local originals…');
        try{
          const answer=await api.manageOriginalSession(action,key);
          if(!available()||generation!==epoch)return;
          const r=answer?.value;
          const phases={'revocation-review':['review','retained','unavailable'],
            'revocation-save':['declined','retained','unavailable'],'revocation-history':['no-record','retained']};
          if(answer?.ok!==true||r?.account!==selected.account||r.requestDigest!==key||!phases[action].includes(r.phase)||
             r.managementStatus!=='WALLET_V4_MANAGEMENT_PROOF_NOT_SUPPLIED'||r.outcomeUnknown!==true||
             ['authorized','transactionAuthorized','managementApproved','retryAuthorized','newSession',
               'remoteRevocationConfirmed','remoteLookupAvailable','globalRevocation'].some(k=>r[k]!==false)||
             ['localStopped','expired','originalUnresolved'].some(k=>typeof r[k]!=='boolean')||
             ['address','deviceId','operationId','expiresAt'].some(k=>typeof r[k]!=='string')||
             !/^ynx1[0-9a-z]{38}$/.test(r.address)||!/^wm-[0-9a-f]{64}$/.test(r.deviceId)||
             !/^[0-9a-f]{64}$/.test(r.operationId)||!Number.isFinite(Date.parse(r.expiresAt))||
             (r.phase==='retained'?!Number.isFinite(Date.parse(r.savedAt)):r.savedAt!==null)||
             (r.phase==='review'&&(r.expired||r.localStopped||r.originalUnresolved||Date.parse(r.expiresAt)<=Date.now()))||
             (v&&['address','operationId','deviceId','expiresAt'].some(k=>v[k]!==r[k])))throw Error('Wrong original');
          draw(r);
        }catch{if(available()&&generation===epoch)draw(null,true);}
        finally{running=false;}
      });
    }
    if(v?.phase==='review')button('revocation-save',text('核对并仅保存本机意向','Review and save locally'));
    else if(!error&&v?.phase!=='retained'&&v?.phase!=='unavailable'&&!v?.expired&&!v?.localStopped&&!v?.originalUnresolved)
      button('revocation-review',text('查看撤销对象','Review session'));
    button('revocation-history',text('查询本机原记录','Check local record'));
  }
  panel.addEventListener('toggle',()=>{if(!panel.open)draw();});
  draw();
}
