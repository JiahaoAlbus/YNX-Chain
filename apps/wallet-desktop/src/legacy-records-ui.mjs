// Historical records are loaded only on the history page. An observation
// is always an explicit action and cannot remove an unresolved operation.
export function createLegacyRecordsUI({root,api,context,language}) {
  let generation=0;
  const t=(en,zh)=>language().startsWith('zh')?zh:en;
  const element=(tag,text)=>{const n=root.ownerDocument.createElement(tag);n.textContent=text;return n;};
  function invalidate(){generation++;root.hidden=true;root.replaceChildren();}
  async function show(){
    invalidate();
    const before=context(), ticket=generation;
    if(!before.account || before.locked || !before.visible)return;
    const current=()=>{
      const now=context();
      return ticket===generation && now.visible && !now.locked && now.account===before.account && now.revision===before.revision;
    };
    function warn(){
      if(!current())return;
      root.replaceChildren(element('p',t('Older records could not be read. Preserve the original files.','旧记录暂时无法读取，请保留原始文件。')));
      root.hidden=false;
    }
    try{
      const data=await api.crossChainHistory();
      if(!current())return;
      const page=data?.value;
      if(!data?.ok||page?.scope!=='stored-history'||page.account!==before.account||page.canRetry!==false||page.writes!==false||page.absenceIsProof!==false||!Array.isArray(page.records))return warn();
      if(!page.records.length)return;
      const ids=new Set();
      const nodes=[element('h3',t('Earlier transfers · read only','旧转账记录 · 只读')),
        element('p',t('Local records do not confirm settlement. Do not send again.','本机记录不能证明已到账。结果未明时请勿重复付款。'))];
      for(const record of page.records){
        if(record.account!==before.account||ids.has(record.id)||!Array.isArray(record.operations))return warn();
        ids.add(record.id);
        const details=element('details','');
        details.append(element('summary',record.id),element('p',t('Recipient ','收款方 ')+record.recipient));
        const operations=new Set();
        for(const op of record.operations){
          if(operations.has(op.id))return warn();
          operations.add(op.id);
          const row=element('div','');
          const label={approve:t('Allowance','额度授权'),burn:t('Source','原网络'),mint:t('Destination','目标网络')}[op.step];
          row.append(element('p',(label||t('Operation','操作'))+' · '+op.id),element('code',op.hash||t('Hash not recorded · UNKNOWN','未记录哈希 · UNKNOWN')));
          if(label&&!api.localAccountQA){
            const check=element('button',t('Check original','只查原交易')),result=element('p','');
            check.type='button';
            check.addEventListener('click',async()=>{
              if(!current()||check.disabled)return;
              check.disabled=true;result.textContent=t('Checking…','查询中…');
              let message=t('Result unknown. Do not send again.','结果未知，请勿重发。');
              try{
                const reply=await api.crossChainObserve({id:record.id,operationId:op.id});
                const v=reply?.value;
                if(reply?.ok && v?.scope==='rpc-observation' && v.writes===false&&v.independentFinality===false&&v.canRetry===false&&
                   v.id===record.id&&v.operationId===op.id&&v.step===op.step&&/^0x[0-9a-f]{64}$/.test(v.transactionHash)&&(!op.hash||v.transactionHash===op.hash)){
                  if(v.observation?.state==='receipt-observed'||v.observation?.state==='proof-observed')
                    message=t('Node reported evidence. Final outcome unverified.','节点有记录，最终结果仍未验证。');
                  message+=' '+v.transactionHash;
                }
              }catch{}
              if(current()){result.textContent=message;check.disabled=false;}
            });
            row.append(check,result);
          }
          details.append(row);
        }
        nodes.push(details);
      }
      if(current()){root.replaceChildren(...nodes);root.hidden=false;}
    }catch{warn();}
  }
  return {invalidate,show};
}
